import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { io } from 'socket.io-client';
const origin = process.env.TEST_ORIGIN ?? 'http://127.0.0.1:5173';
const prefix = randomUUID().slice(0, 8);
async function request(method, path, token, body, expected = 200) {
  const response = await fetch(origin + '/api' + path, { method, headers: {
    ...(token ? { Authorization: 'Bearer ' + token } : {}),
    ...(body ? { 'Content-Type': 'application/json' } : {}),
  }, body: body ? JSON.stringify(body) : undefined });
  const result = response.status === 204 ? null : await response.json();
  assert.equal(response.status, expected, method + ' ' + path + ': ' + JSON.stringify(result));
  return result;
}
const password = randomUUID();
const register = role => request('POST', '/auth/register', null, { email: prefix + '-' + role + '@example.com', password }, 201);
const [admin, member, outsider] = await Promise.all(['admin', 'member', 'outsider'].map(register));
const login = await request('POST', '/auth/login', null, { email: admin.user.email, password });
assert.equal(login.user.id, admin.user.id);
const workspace = await request('POST', '/workspaces', admin.token, { name: 'Smoke ' + prefix }, 201);
const path = '/workspaces/' + workspace.id;
await request('GET', path + '/tasks', null, null, 401);
await request('GET', path + '/tasks', outsider.token, null, 403);
await request('POST', path + '/invite', admin.token, { email: member.user.email }, 201);
await request('POST', path + '/invite', member.token, { email: outsider.user.email }, 403);
const socket = io(origin, { auth: { token: member.token } });
try {
  const joined = await socket.timeout(5000).emitWithAck('join_workspace', workspace.id);
  assert.equal(joined.ok, true);
  const broadcast = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('task_created was not broadcast')), 5000);
    socket.once('task_created', payload => { clearTimeout(timer); resolve(payload); });
  });
  const task = await request('POST', path + '/tasks', admin.token, { title: 'Task A', dueDate: '2000-01-01', assigneeId: member.user.id }, 201);
  assert.equal((await broadcast).id, task.id);
  const other = await request('POST', path + '/tasks', admin.token, { title: 'Task B', status: 'Processing' }, 201);
  await request('PUT', '/tasks/' + task.id, outsider.token, { title: 'Forbidden' }, 403);
  await Promise.all([0, 1].map(order => request('PUT', '/tasks/' + task.id, admin.token, { status: 'Processing', order })));
  const ordered = await request('GET', path + '/tasks', member.token);
  assert.deepEqual(ordered.map(item => item.order), [0, 1]);
  await request('POST', '/tasks/' + task.id + '/subtasks', member.token, { title: 'Check it' }, 201);
  await request('POST', '/tasks/' + task.id + '/comments', member.token, { content: 'Test comment' }, 201);
  assert.equal((await request('GET', path + '/analytics', admin.token)).overdueTasks, 1);
  await request('PUT', '/tasks/' + task.id, admin.token, { status: 'Done', order: 0 });
  const analytics = await request('GET', path + '/analytics', admin.token);
  assert.equal(analytics.completionPercentage, 50);
  assert.equal(analytics.overdueTasks, 0);
  assert.equal(analytics.completedOverTime.at(-1).count, 1);
  await request('DELETE', '/tasks/' + other.id, member.token, null, 204);
  await request('DELETE', '/tasks/' + task.id, admin.token, null, 204);
  assert.deepEqual(await request('GET', path + '/tasks', member.token), []);
  console.log('PASS: JWT, roles, task CRUD, concurrent positions, socket event, checklist, comment and overdue analytics');
} finally {
  socket.disconnect();
}
