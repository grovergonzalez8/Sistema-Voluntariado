import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { clearTimeout, setTimeout } from 'node:timers';
import { setTimeout as delay } from 'node:timers/promises';

const admin = '00000000-0000-4000-8000-000000000004';
const projectLabel = 'sistema-voluntariado';
const timeoutMs = 15_000;

function run(command, args, input, env) {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    input,
    env,
    timeout: timeoutMs,
  });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

function database() {
  const psql = ['-X', '-qAt', '-w', '-U', 'postgres'];
  // The native route is confined to a dedicated disposable loopback database.
  const port = process.env.GROUPS_TEST_PG_PORT;
  if (port !== undefined) {
    assert.match(port, /^[1-9][0-9]{3,4}$/u);
    assert.ok(Number(port) <= 65_535);
    const env = Object.fromEntries(
      Object.entries(process.env).filter(
        ([name]) => !name.toUpperCase().startsWith('PG'),
      ),
    );
    return {
      command: 'psql',
      args: [
        ...psql,
        '-h',
        '127.0.0.1',
        '-p',
        port,
        '-d',
        'groups_v1_validation',
      ],
      env,
    };
  }

  assert.ok(!process.env.DOCKER_HOST, 'Use a local Docker context.');
  const context = run('docker', ['context', 'show']);
  const endpoint = run('docker', [
    'context',
    'inspect',
    context,
    '--format',
    '{{.Endpoints.docker.Host}}',
  ]);
  assert.match(endpoint, /^(?:unix:\/\/\/|npipe:\/\/\/\.\/pipe\/)/u);
  const container = run('docker', [
    '--context',
    context,
    'ps',
    '--no-trunc',
    '--filter',
    'label=com.supabase.cli.project=' + projectLabel,
    '--filter',
    'name=^/supabase_db_' + projectLabel + '$',
    '--format',
    '{{.ID}}',
  ]);
  assert.match(
    container,
    /^[0-9a-f]{64}$/u,
    'Expected one running local project database.',
  );
  return {
    command: 'docker',
    args: [
      '--context',
      context,
      'exec',
      '-i',
      container,
      'psql',
      ...psql,
      '-d',
      'postgres',
    ],
  };
}

function sql(db, statement) {
  return run(
    db.command,
    [...db.args, '-v', 'ON_ERROR_STOP=1'],
    statement,
    db.env,
  );
}

function authenticated(user = admin) {
  return `begin;
set local role authenticated;
set local request.jwt.claims = '{"sub":"${user}","role":"authenticated"}';
set local statement_timeout = '12s';`;
}

function asAdmin(db, statement) {
  return sql(db, [authenticated(), statement, 'commit;'].join('\n'));
}

class Session {
  #db;
  #name = 'groups-v1-test-' + randomUUID();
  #child;
  #stdout;
  #exit;
  #stderr = '';

  constructor(db) {
    this.#db = db;
    const { command, args, env } = db;
    this.#child = spawn(command, args, {
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.#stdout = createInterface({ input: this.#child.stdout });
    this.#child.stderr.setEncoding('utf8').on('data', (chunk) => {
      this.#stderr += chunk;
    });
    this.#child.on('error', (error) => {
      this.#stderr += error.message;
    });
    this.#child.stdin.on('error', (error) => {
      this.#stderr += error.message;
    });
    this.#exit = new Promise((resolve) => this.#child.once('close', resolve));
  }

  async begin(user) {
    const pid = Number(
      await this.query(
        `set application_name = '${this.#name}';\n${authenticated(user)}\nselect pg_backend_pid();`,
      ),
    );
    assert.ok(Number.isSafeInteger(pid) && pid > 0);
    return pid;
  }

  query(statement) {
    const marker = '__END_' + randomUUID();
    const lines = [];
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        this.#stdout.off('line', onLine);
        this.#child.off('close', onClose);
      };
      const fail = (message) => {
        cleanup();
        reject(new Error(message + ': ' + this.#stderr));
      };
      const onClose = () => fail('psql exited before command completion');
      const onLine = (line) => {
        if (line === marker) {
          cleanup();
          resolve(lines.join('\n'));
        } else {
          lines.push(line);
        }
      };
      const timer = setTimeout(() => fail('psql command timed out'), timeoutMs);
      this.#stdout.on('line', onLine);
      this.#child.once('close', onClose);
      if (!this.#child.stdin.writable) onClose();
      else this.#child.stdin.write(statement + '\n\\echo ' + marker + '\n');
    });
  }

  async close() {
    this.#child.stdin.end('rollback;\n\\q\n');
    const timer = setTimeout(() => this.#child.kill(), 2_000);
    try {
      await this.#exit;
    } finally {
      clearTimeout(timer);
    }
    // A disconnected Docker client can leave its server backend alive briefly.
    const owned = `from pg_stat_activity where application_name = '${this.#name}'`;
    sql(this.#db, `select pg_terminate_backend(pid, 2000) ${owned};`);
    assert.equal(sql(this.#db, `select count(*) ${owned};`), '0');
  }
}

async function waitForBlock(db, waiter, holder) {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    if (sql(db, `select ${holder} = any(pg_blocking_pids(${waiter}));`) === 't')
      return;
    await delay(25);
  }
  assert.fail(`PostgreSQL did not observe PID ${waiter} blocked by ${holder}`);
}

function checkResult(output, expected = '00000') {
  const result = output.split('\n').at(-1).trim();
  if (expected === '00000') assert.match(result, /^00000(?: |$)/u);
  else assert.equal(result, expected);
}

async function race(db, first, second, options = {}) {
  const holder = new Session(db);
  const contender = new Session(db);
  const status = '\n\\echo :SQLSTATE :LAST_ERROR_MESSAGE';
  try {
    const holderPid = await holder.begin(options.firstUser);
    const contenderPid = await contender.begin(options.secondUser);
    checkResult(await holder.query((options.prelock ?? first) + status));
    const pending = contender.query(second + status);
    void pending.catch(() => undefined);
    await waitForBlock(db, contenderPid, holderPid);
    if (options.prelock)
      checkResult(await holder.query(first + status), options.firstError);
    const finish = options.firstError ? 'rollback;' : 'commit;';
    checkResult(await holder.query(finish + status));
    checkResult(await pending, options.secondError);
    checkResult(
      await contender.query(
        (options.secondError ? 'rollback;' : 'commit;') + status,
      ),
    );
  } finally {
    await Promise.all([holder.close(), contender.close()]);
  }
}

function makeFixture() {
  const group = randomUUID();
  const volunteer = randomUUID();
  const user = randomUUID();
  const account = randomUUID();
  return {
    group,
    volunteer,
    user,
    account,
    add: `select id from public.add_volunteer_group_member('${group}', '${volunteer}');`,
    archive: `select id from public.archive_volunteer_group('${group}', 1);`,
    edit: `select id from public.update_volunteer_group('${group}', 1, 'Edited group');`,
    prelock: `reset role;
      select id from public.volunteer_groups where id = '${group}' for update;
      set local role authenticated;`,
    end: (id) =>
      `select id from public.end_volunteer_group_membership('${group}', '${id}');`,
  };
}

function seed(db, fixture) {
  sql(
    db,
    `
    begin;
    insert into public.volunteers (id, full_name) values ('${fixture.volunteer}', 'Groups race fixture');
    insert into public.volunteer_groups (id, name) values ('${fixture.group}', 'Groups race fixture');
    commit;
  `,
  );
}

function seedAdmin(db, { user, account }) {
  sql(
    db,
    `
    begin;
    insert into auth.users (id, email, raw_app_meta_data, raw_user_meta_data)
      values ('${user}', '${user}@example.invalid', '{}', '{}');
    insert into public.accounts (id, auth_user_id, status) values ('${account}', '${user}', 'active');
    insert into public.user_roles (user_id, role_id)
      select '${user}', id from public.roles where code = 'administrator';
    commit;
  `,
  );
}

function cleanup(db, { group, volunteer, user, account }) {
  sql(
    db,
    `
    begin;
    set local session_replication_role = replica;
    delete from public.audit_logs where
      (entity_type = 'volunteer_group' and entity_id = '${group}')
      or (entity_type = 'volunteer_group_membership' and entity_id in (
        select id from public.volunteer_group_memberships where group_id = '${group}'
      ))
      or (entity_type = 'volunteer' and entity_id = '${volunteer}')
      or (entity_type = 'account' and entity_id = '${account}')
      or (entity_type = 'profile' and entity_id = '${user}');
    delete from public.volunteer_group_memberships where group_id = '${group}';
    delete from public.volunteer_groups where id = '${group}';
    delete from public.volunteers where id = '${volunteer}';
    delete from public.account_status_history where account_id = '${account}';
    delete from public.accounts where id = '${account}';
    delete from public.user_roles where user_id = '${user}';
    delete from public.profiles where id = '${user}';
    delete from auth.users where id = '${user}';
    commit;
  `,
  );
}

function assertState(db, { group }, expected) {
  const result = sql(
    db,
    `
    select name, status, revision,
      (select count(*) from public.volunteer_group_memberships where group_id = '${group}' and ended_at is null),
      (select count(*) from public.volunteer_group_memberships where group_id = '${group}' and ended_at is not null)
    from public.volunteer_groups where id = '${group}';
    select audit.action, count(*) from public.audit_logs as audit
    where (audit.entity_type = 'volunteer_group' and audit.entity_id = '${group}')
      or (audit.entity_type = 'volunteer_group_membership' and audit.entity_id in (
        select id from public.volunteer_group_memberships where group_id = '${group}'
      ))
    group by audit.action;
  `,
  );
  const [state, ...events] = result.split(/\r?\n/u);
  assert.equal(
    state,
    [expected.name ?? 'Groups race fixture', ...expected.state].join('|'),
  );
  assert.deepEqual(
    events.sort(),
    ['volunteer_group.created|1', ...expected.events].sort(),
  );
}

function scenario(title, exercise) {
  test('Groups: ' + title, { timeout: 35_000 }, async () => {
    const db = database();
    const fixture = makeFixture();
    try {
      seed(db, fixture);
      await exercise(db, fixture);
    } finally {
      cleanup(db, fixture);
    }
  });
}

scenario(
  'concurrent adds create one active occurrence and event',
  async (db, fixture) => {
    await race(db, fixture.add, fixture.add, {
      secondError: '23505 group_membership_already_active',
    });
    assertState(db, fixture, {
      state: ['active', 1, 1, 0],
      events: ['volunteer_group_membership.started|1'],
    });
  },
);

for (const addFirst of [true, false]) {
  scenario(
    `${addFirst ? 'add' : 'archive'} wins the add/archive race`,
    async (db, fixture) => {
      await race(
        db,
        addFirst ? fixture.add : fixture.archive,
        addFirst ? fixture.archive : fixture.add,
        {
          secondError: addFirst
            ? '23514 group_has_active_memberships'
            : '23514 group_archived',
        },
      );
      assertState(
        db,
        fixture,
        addFirst
          ? {
              state: ['active', 1, 1, 0],
              events: ['volunteer_group_membership.started|1'],
            }
          : {
              state: ['archived', 2, 0, 0],
              events: ['volunteer_group.archived|1'],
            },
      );
    },
  );
}

for (const endFirst of [true, false]) {
  scenario(
    `${endFirst ? 'end' : 'archive attempt'} reaches the last-member check first`,
    async (db, fixture) => {
      const end = fixture.end(asAdmin(db, fixture.add));
      if (endFirst) {
        await race(db, end, fixture.archive);
      } else {
        await race(db, fixture.archive, end, {
          prelock: fixture.prelock,
          firstError: '23514 group_has_active_memberships',
        });
      }
      const events = [
        'volunteer_group_membership.started|1',
        'volunteer_group_membership.ended|1',
      ];
      if (endFirst) events.push('volunteer_group.archived|1');
      assertState(db, fixture, {
        state: endFirst ? ['archived', 2, 0, 1] : ['active', 1, 0, 1],
        events,
      });
    },
  );
}

scenario(
  'concurrent ends finalize the same occurrence only once',
  async (db, fixture) => {
    const end = fixture.end(asAdmin(db, fixture.add));
    await race(db, end, end, {
      secondError: '23514 group_membership_already_ended',
    });
    assertState(db, fixture, {
      state: ['active', 1, 0, 1],
      events: [
        'volunteer_group_membership.started|1',
        'volunteer_group_membership.ended|1',
      ],
    });
  },
);

for (const rejoinFirst of [true, false])
  scenario(
    `${rejoinFirst ? 'rejoin' : 'old end'} reaches the group first without ending the new occurrence`,
    async (db, fixture) => {
      const oldId = asAdmin(db, fixture.add);
      const end = fixture.end(oldId);
      asAdmin(db, end);
      const error = '23514 group_membership_already_ended';
      if (rejoinFirst) await race(db, fixture.add, end, { secondError: error });
      else
        await race(db, end, fixture.add, {
          prelock: fixture.prelock,
          firstError: error,
        });
      assert.equal(
        sql(
          db,
          `
    select id <> '${oldId}' from public.volunteer_group_memberships
    where group_id = '${fixture.group}' and ended_at is null;
  `,
        ),
        't',
      );
      assertState(db, fixture, {
        state: ['active', 1, 1, 1],
        events: [
          'volunteer_group_membership.started|2',
          'volunteer_group_membership.ended|1',
        ],
      });
    },
  );

for (const [title, winner, loser] of [
  ['edit against edit', 'edit', 'edit'],
  ['edit against archive', 'edit', 'archive'],
  ['archive against edit', 'archive', 'edit'],
]) {
  scenario(`${title} rejects the old revision`, async (db, fixture) => {
    await race(db, fixture[winner], fixture[loser], {
      secondError: '23514 group_revision_conflict',
    });
    assertState(
      db,
      fixture,
      winner === 'edit'
        ? {
            name: 'Edited group',
            state: ['active', 2, 0, 0],
            events: ['volunteer_group.updated|1'],
          }
        : {
            state: ['archived', 2, 0, 0],
            events: ['volunteer_group.archived|1'],
          },
    );
  });
}

for (const revokeRole of [false, true]) {
  for (const revokeFirst of [false, true]) {
    const change = revokeRole ? 'role revocation' : 'account suspension';
    scenario(
      `${revokeFirst ? change : 'group mutation'} wins the ${change} race`,
      async (db, fixture) => {
        seedAdmin(db, fixture);
        const revoke = revokeRole
          ? `select id from public.manage_account_role('${fixture.account}', 'administrator', 'revoke');`
          : `select id from public.change_account_status('${fixture.account}', 'suspended', 'Groups race fixture');`;
        if (revokeFirst) {
          await race(db, revoke, fixture.add, {
            secondUser: fixture.user,
            secondError: '42501 permission_denied',
          });
        } else {
          await race(db, fixture.add, revoke, { firstUser: fixture.user });
        }
        await assertAuthorityRevoked(db, fixture);
        assertState(
          db,
          fixture,
          revokeFirst
            ? { state: ['active', 1, 0, 0], events: [] }
            : {
                state: ['active', 1, 1, 0],
                events: ['volunteer_group_membership.started|1'],
              },
        );
      },
    );
  }
}

async function assertAuthorityRevoked(db, fixture) {
  const session = new Session(db);
  try {
    await session.begin(fixture.user);
    checkResult(
      await session.query(
        fixture.edit + '\n\\echo :SQLSTATE :LAST_ERROR_MESSAGE',
      ),
      '42501 permission_denied',
    );
  } finally {
    await session.close();
  }
}
