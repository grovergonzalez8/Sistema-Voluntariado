import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { clearTimeout, setTimeout } from 'node:timers';
import { setTimeout as delay } from 'node:timers/promises';

const adminId = '00000000-0000-4000-8000-000000000004';
const managerId = '00000000-0000-4000-8000-000000000007';
const managerAccountId = '10000000-0000-4000-8000-000000000007';
const timeoutMs = 15_000;
const projectLabel = 'sistema-voluntariado';

function docker(args, input) {
  const result = spawnSync('docker', args, {
    encoding: 'utf8',
    input,
    timeout: timeoutMs,
  });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

function databaseArgs() {
  assert.ok(!process.env.DOCKER_HOST, 'Use a local Docker context.');
  const context = docker(['context', 'show']);
  const endpoint = docker([
    'context',
    'inspect',
    context,
    '--format',
    '{{.Endpoints.docker.Host}}',
  ]);
  assert.match(endpoint, /^(?:unix:\/\/\/|npipe:\/\/\/\/\.\/pipe\/)/u);
  const container = docker([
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
    'Expected exactly one running local project database.',
  );
  return [
    '--context',
    context,
    'exec',
    '-i',
    container,
    'psql',
    '-X',
    '-qAt',
    '-U',
    'postgres',
    '-d',
    'postgres',
  ];
}

function runSql(args, sql) {
  return docker([...args, '-v', 'ON_ERROR_STOP=1'], sql);
}

function authenticated(userId = adminId) {
  return [
    'begin;',
    'set local role authenticated;',
    'set local request.jwt.claims = \'{"sub":"' +
      userId +
      '","role":"authenticated"}\';',
    "set local statement_timeout = '12000ms';",
  ].join('\n');
}

function executeAsAdmin(args, sql) {
  return runSql(args, [authenticated(), sql, 'commit;'].join('\n'));
}

class PsqlSession {
  #child;
  #stdout;
  #closed;
  #stderr = '';
  #exit;

  constructor(args) {
    this.#child = spawn('docker', args, { stdio: ['pipe', 'pipe', 'pipe'] });
    this.#stdout = createInterface({ input: this.#child.stdout });
    this.#child.stderr.setEncoding('utf8');
    this.#child.stderr.on('data', (chunk) => {
      this.#stderr += chunk;
    });
    this.#child.stdin.on('error', (error) => {
      this.#stderr += error.message;
    });
    this.#child.on('error', (error) => {
      this.#stderr += error.message;
    });
    this.#closed = false;
    this.#exit = new Promise((resolve) => {
      this.#child.once('close', () => {
        this.#closed = true;
        resolve();
      });
    });
  }

  query(sql) {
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
      const onClose = () => fail('psql closed before command completion');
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
      if (this.#closed) onClose();
      else this.#child.stdin.write(sql + '\n\\echo ' + marker + '\n');
    });
  }

  async close() {
    if (this.#closed) return;
    this.#child.stdin.end('rollback;\n\\q\n');
    const timer = setTimeout(() => this.#child.kill('SIGKILL'), 2_000);
    try {
      await this.#exit;
    } finally {
      clearTimeout(timer);
    }
  }
}

async function begin(session, userId) {
  const pid = Number(
    await session.query(authenticated(userId) + '\nselect pg_backend_pid();'),
  );
  assert.ok(
    Number.isSafeInteger(pid) && pid > 0,
    'Expected a PostgreSQL backend PID',
  );
  return pid;
}

async function assertBlocked(args, waiter, holder) {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    if (
      runSql(
        args,
        'select ' + holder + ' = any(pg_blocking_pids(' + waiter + '));',
      ) === 't'
    )
      return;
    await delay(25);
  }
  assert.fail(
    'PostgreSQL did not observe contender ' +
      waiter +
      ' blocked by holder ' +
      holder,
  );
}

async function race(
  args,
  holderSql,
  contenderSql,
  expectedMessage,
  options = {},
) {
  const holder = new PsqlSession(args);
  const contender = new PsqlSession(args);
  try {
    const holderPid = await begin(holder, options.holderUser);
    const contenderPid = await begin(contender, options.contenderUser);
    const sqlState = '\n\\echo :SQLSTATE';
    assert.equal(
      (await holder.query(holderSql + sqlState)).split('\n').at(-1),
      '00000',
    );
    const pending = contender.query(
      contenderSql + sqlState + ' :LAST_ERROR_MESSAGE',
    );
    // A failed wait still drains the contender when both sessions are closed.
    void pending.catch(() => undefined);
    await assertBlocked(args, contenderPid, holderPid);
    assert.equal(await holder.query('commit;' + sqlState), '00000');
    const result = (await pending).split('\n').at(-1).trim();
    if (expectedMessage) {
      assert.equal(
        result,
        (options.sqlState ?? '23514') + ' ' + expectedMessage,
      );
      await contender.query('rollback;');
    } else {
      assert.match(result, /^00000(?: |$)/u);
      assert.equal(await contender.query('commit;' + sqlState), '00000');
    }
  } finally {
    await holder.close();
    await contender.close();
  }
}

function fixture() {
  return {
    project: randomUUID(),
    volunteers: [randomUUID(), randomUUID()],
    assignments: [randomUUID(), randomUUID()],
  };
}

function seed(args, data, assigned) {
  runSql(
    args,
    "insert into public.projects (id, name) values ('" +
      data.project +
      "', 'Tasks race " +
      data.project +
      "');",
  );
  if (!assigned) return;
  for (const [index, volunteer] of data.volunteers.entries()) {
    runSql(
      args,
      [
        "insert into public.volunteers (id, full_name) values ('" +
          volunteer +
          "', 'Tasks fixture " +
          volunteer +
          "');",
        'insert into public.project_volunteer_assignments (id, project_id, volunteer_id)',
        "values ('" +
          data.assignments[index] +
          "', '" +
          data.project +
          "', '" +
          volunteer +
          "');",
      ].join('\n'),
    );
  }
}

function cleanup(args, data) {
  const project = "'" + data.project + "'";
  const volunteers = data.volunteers.map((id) => "'" + id + "'").join(', ');
  runSql(
    args,
    [
      'begin;',
      'set local session_replication_role = replica;',
      'delete from public.audit_logs where',
      "(entity_type = 'project' and entity_id = " + project + ')',
      "or (entity_type = 'volunteer' and entity_id in (" + volunteers + '))',
      "or (entity_type = 'project_task' and entity_id in (",
      '  select id from public.project_tasks where project_id = ' +
        project +
        '))',
      "or (entity_type = 'project_assignment' and entity_id in (",
      '  select id from public.project_volunteer_assignments where project_id = ' +
        project +
        '))',
      "or (entity_type = 'project_manager_assignment' and entity_id in (",
      '  select id from public.project_manager_assignments where project_id = ' +
        project +
        '));',
      'delete from public.project_tasks where project_id = ' + project + ';',
      'delete from public.project_volunteer_assignments where project_id = ' +
        project +
        ';',
      'delete from public.project_manager_assignments where project_id = ' +
        project +
        ';',
      'delete from public.projects where id = ' + project + ';',
      'delete from public.volunteers where id in (' + volunteers + ');',
      'commit;',
    ].join('\n'),
  );
}

function taskAuditCount(args, project) {
  return runSql(
    args,
    [
      'select count(*) from public.audit_logs as audit',
      'join public.project_tasks as task on task.id = audit.entity_id',
      "where audit.entity_type = 'project_task' and task.project_id = '" +
        project +
        "';",
    ].join('\n'),
  );
}

const closeCases = [
  { createFirst: true, conflict: 'project_has_open_tasks', state: 'active|1' },
  { createFirst: false, conflict: 'project_closed', state: 'closed|0' },
];

for (const { createFirst, conflict, state } of closeCases) {
  test(
    'Tasks: ' +
      (createFirst ? 'create' : 'close') +
      ' wins the create/close race',
    async () => {
      const args = databaseArgs();
      const data = fixture();
      const create =
        "select id from public.create_project_task('" +
        data.project +
        "', 'Race task');";
      const close =
        "select status from public.close_project('" + data.project + "');";
      try {
        seed(args, data, false);
        await race(
          args,
          createFirst ? create : close,
          createFirst ? close : create,
          conflict,
        );
        assert.equal(
          runSql(
            args,
            [
              'select project.status, count(task.id) from public.projects as project',
              'left join public.project_tasks as task on task.project_id = project.id',
              "where project.id = '" + data.project + "' group by project.id;",
            ].join('\n'),
          ),
          state,
        );
        assert.equal(
          taskAuditCount(args, data.project),
          createFirst ? '1' : '0',
        );
        assert.equal(
          runSql(
            args,
            "select count(*) from public.audit_logs where action = 'project.closed' and entity_id = '" +
              data.project +
              "';",
          ),
          createFirst ? '0' : '1',
        );
      } finally {
        cleanup(args, data);
      }
    },
  );
}

const reassignmentCases = [
  {
    away: false,
    reassignFirst: true,
    conflict: 'assignment_has_open_tasks',
    reassigned: true,
    finished: false,
  },
  {
    away: false,
    reassignFirst: false,
    conflict: 'project_task_assignment_ineligible',
    reassigned: false,
    finished: true,
  },
  {
    away: true,
    reassignFirst: true,
    conflict: undefined,
    reassigned: true,
    finished: true,
  },
];

for (const {
  away,
  reassignFirst,
  conflict,
  reassigned,
  finished,
} of reassignmentCases) {
  const direction = away ? 'away from' : 'onto';
  const first = reassignFirst ? 'reassignment' : 'finish';
  test(
    'Tasks: ' +
      first +
      ' first when reassigning ' +
      direction +
      ' the finishing assignment',
    async () => {
      const args = databaseArgs();
      const data = fixture();
      const [initial, destination] = data.assignments;
      const finishing = away ? initial : destination;
      try {
        seed(args, data, true);
        const task = executeAsAdmin(
          args,
          "select id from public.create_project_task('" +
            data.project +
            "', 'Race task', requested_assignment_id => '" +
            initial +
            "');",
        );
        assert.match(task, /^[0-9a-f-]{36}$/u);
        const reassign =
          "select id from public.update_project_task('" +
          data.project +
          "', '" +
          task +
          "', 1, 'Race task', null, 'normal', null, '" +
          destination +
          "');";
        const finish =
          "select assignment_id from public.finish_project_volunteer_assignment('" +
          finishing +
          "');";
        await race(
          args,
          reassignFirst ? reassign : finish,
          reassignFirst ? finish : reassign,
          conflict,
        );

        assert.equal(
          runSql(
            args,
            "select assignment_id, revision from public.project_tasks where id = '" +
              task +
              "';",
          ),
          reassigned ? destination + '|2' : initial + '|1',
        );
        assert.equal(
          runSql(
            args,
            "select ended_at is not null from public.project_volunteer_assignments where id = '" +
              finishing +
              "';",
          ),
          finished ? 't' : 'f',
        );
        assert.equal(
          taskAuditCount(args, data.project),
          reassigned ? '2' : '1',
        );
        assert.equal(
          runSql(
            args,
            "select count(*) from public.audit_logs where action = 'project_assignment.ended' and entity_id = '" +
              finishing +
              "';",
          ),
          finished ? '1' : '0',
        );
        if (reassigned) {
          assert.equal(
            runSql(
              args,
              [
                "select metadata ->> 'previous_assignment_id', metadata ->> 'new_assignment_id'",
                "from public.audit_logs where entity_type = 'project_task' and action = 'project_task.updated'",
                "and entity_id = '" + task + "';",
              ].join('\n'),
            ),
            initial + '|' + destination,
          );
        }
      } finally {
        cleanup(args, data);
      }
    },
  );
}

test('Tasks: resolution releases a close waiting on the last open task', async () => {
  const args = databaseArgs();
  const data = fixture();
  try {
    seed(args, data, false);
    const task = executeAsAdmin(
      args,
      "select id from public.create_project_task('" +
        data.project +
        "', 'Race task');",
    );
    assert.match(task, /^[0-9a-f-]{36}$/u);
    await race(
      args,
      "select id from public.transition_project_task('" +
        data.project +
        "', '" +
        task +
        "', 1, 'completed');",
      "select status from public.close_project('" + data.project + "');",
    );
    assert.equal(
      runSql(
        args,
        [
          'select project.status, task.status, task.revision from public.projects as project',
          'join public.project_tasks as task on task.project_id = project.id',
          "where project.id = '" + data.project + "';",
        ].join('\n'),
      ),
      'closed|completed|2',
    );
    assert.equal(taskAuditCount(args, data.project), '2');
  } finally {
    cleanup(args, data);
  }
});

const revisionCases = [
  { winner: 'edit', loser: 'complete', final: 'Edited task|2|pending' },
  { winner: 'complete', loser: 'edit', final: 'Race task|2|completed' },
  { winner: 'edit', loser: 'edit', final: 'Edited task|2|pending' },
  { winner: 'complete', loser: 'cancel', final: 'Race task|2|completed' },
];

for (const { winner, loser, final } of revisionCases) {
  test(
    'Tasks: ' +
      winner +
      ' invalidates concurrent ' +
      loser +
      ' on the same revision',
    async () => {
      const args = databaseArgs();
      const data = fixture();
      try {
        seed(args, data, false);
        const task = executeAsAdmin(
          args,
          "select id from public.create_project_task('" +
            data.project +
            "', 'Race task');",
        );
        assert.match(task, /^[0-9a-f-]{36}$/u);
        const key = "'" + data.project + "', '" + task + "', 1";
        const commands = {
          edit:
            'select id from public.update_project_task(' +
            key +
            ", 'Edited task', null, 'high', null, null);",
          complete:
            'select id from public.transition_project_task(' +
            key +
            ", 'completed');",
          cancel:
            'select id from public.transition_project_task(' +
            key +
            ", 'cancelled');",
        };
        await race(
          args,
          commands[winner],
          commands[loser],
          'project_task_revision_conflict',
        );
        assert.equal(
          runSql(
            args,
            "select title, revision, status from public.project_tasks where id = '" +
              task +
              "';",
          ),
          final,
        );
        assert.equal(taskAuditCount(args, data.project), '2');
      } finally {
        cleanup(args, data);
      }
    },
  );
}

for (const mutationFirst of [true, false]) {
  const first = mutationFirst ? 'manager mutation' : 'scope removal';
  test('Tasks: ' + first + ' wins the scope-removal race', async () => {
    const args = databaseArgs();
    const data = fixture();
    try {
      seed(args, data, false);
      const scope = executeAsAdmin(
        args,
        "select assignment_id from public.assign_project_manager('" +
          data.project +
          "', '" +
          managerAccountId +
          "');",
      );
      assert.match(scope, /^[0-9a-f-]{36}$/u);
      const create =
        "select id from public.create_project_task('" +
        data.project +
        "', 'Scoped task');";
      const remove =
        "select assignment_id from public.finish_project_manager_assignment('" +
        scope +
        "');";
      if (mutationFirst) {
        await race(args, create, remove, undefined, { holderUser: managerId });
      } else {
        await race(args, remove, create, 'permission_denied', {
          contenderUser: managerId,
          sqlState: '42501',
        });
      }
      assert.equal(
        runSql(
          args,
          "select ended_at is not null from public.project_manager_assignments where id = '" +
            scope +
            "';",
        ),
        't',
      );
      assert.equal(
        taskAuditCount(args, data.project),
        mutationFirst ? '1' : '0',
      );
    } finally {
      cleanup(args, data);
    }
  });
}
