import 'dotenv/config';
import express from 'express';
import { randomBytes } from "node:crypto";
import { createServer } from 'node:http';
import { Server } from 'socket.io';
import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { resolve } from 'node:path';

const db = new PrismaClient();
const secret = process.env.JWT_SECRET || randomBytes(32).toString("hex");
if (!secret || secret.length < 32) throw new Error('Set JWT_SECRET to at least 32 characters');
const app = express();
const server = createServer(app);
const io = new Server(server);
app.use(express.json({ limit: '128kb' }));
const api = express.Router();
app.use('/api', api);
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
const verify = token => jwt.verify(token, secret, { algorithms: ['HS256'], issuer: 'hyperforce' }).sub;
const publicUser = { id: true, email: true, role: true };
const email = z.string().trim().email().max(254).transform(value => value.toLowerCase());
const label = z.string().trim().min(1).max(160);
const credentials = z.object({ email, password: z.string().min(1).refine(value => Buffer.byteLength(value) <= 72, 'Password is too long') });
const session = user => ({ user, token: jwt.sign({}, secret, { subject: user.id, issuer: 'hyperforce', expiresIn: '8h' }) });
api.use('/auth', rateLimit({ windowMs: 15 * 60 * 1000, limit: 50, message: { error: 'Too many attempts. Try again later.' } }));
api.post('/auth/register', async (req, res) => {
  const body = credentials.parse(req.body);
  if (body.password.length < 8) fail(400, 'Use at least eight password characters');
  const user = await db.user.create({ data: { email: body.email, passwordHash: await bcrypt.hash(body.password, 12) }, select: publicUser });
  res.status(201).json(session(user));
});
api.post('/auth/login', async (req, res) => {
  const body = credentials.safeParse(req.body);
  if (!body.success) fail(401, 'Invalid email or password');
  const user = await db.user.findUnique({ where: { email: body.data.email } });
  const hash = user?.passwordHash ?? '$2b$12$G8Dso9MR1ZX6LqDduQdIqOeBZcqEI.P1/viMbn3GaaF5NsZTuiiW.';
  if (!(await bcrypt.compare(body.data.password, hash)) || !user) fail(401, 'Invalid email or password');
  res.json(session({ id: user.id, email: user.email, role: user.role }));
});
api.get('/health', (_req, res) => res.json({ ok: true }));
api.use((req, _res, next) => {
  const match = /^Bearer (\S+)$/i.exec(req.get('authorization') ?? '');
  try { req.userId = verify(match?.[1]); } catch { fail(401, 'Sign in to continue'); }
  next();
});

async function membership(workspaceId, userId, admin = false) {
  const member = await db.membership.findUnique({ where: { workspaceId_userId: { workspaceId, userId } } });
  if (!member || (admin && member.role !== 'Admin')) fail(403, 'Workspace access denied');
  return member;
}
api.get('/workspaces', async (req, res) => {
  const rows = await db.membership.findMany({ where: { userId: req.userId }, include: { workspace: true }, orderBy: { workspace: { name: 'asc' } } });
  res.json(rows.map(row => ({ ...row.workspace, role: row.role })));
});
api.post('/workspaces', async (req, res) => {
  const { name } = z.object({ name: label }).parse(req.body);
  const workspace = await db.workspace.create({ data: { name, ownerId: req.userId, memberships: { create: { userId: req.userId, role: 'Admin' } } } });
  res.status(201).json({ ...workspace, role: 'Admin' });
});
api.get('/workspaces/:id/members', async (req, res) => {
  await membership(req.params.id, req.userId);
  const rows = await db.membership.findMany({ where: { workspaceId: req.params.id }, include: { user: { select: publicUser } } });
  res.json(rows.map(row => ({ ...row.user, role: row.role })));
});
api.post('/workspaces/:id/invite', async (req, res) => {
  const workspaceId = req.params.id;
  await membership(workspaceId, req.userId, true);
  const body = z.object({ email, role: z.enum(['Admin', 'Member']).default('Member') }).parse(req.body);
  const user = await db.user.findUnique({ where: { email: body.email }, select: publicUser });
  if (!user) fail(404, 'Ask your teammate to register first');
  const row = await db.membership.upsert({ where: { workspaceId_userId: { workspaceId, userId: user.id } }, create: { workspaceId, userId: user.id, role: body.role }, update: {} });
  res.status(201).json({ ...user, role: row.role });
});

const taskDetails = {
  assignee: { select: { id: true, email: true } },
  subtasks: { orderBy: { id: 'asc' } },
  comments: { orderBy: { createdAt: 'asc' }, include: { user: { select: { id: true, email: true } } } },
};
const taskBody = z.object({
  title: label, description: z.string().max(20000), status: z.enum(['Pending', 'Processing', 'Done']),
  priority: z.enum(['Low', 'Medium', 'High', 'Urgent']), order: z.number().int().min(0).max(1000000),
  dueDate: z.union([z.string().date(), z.string().datetime({ offset: true })]).transform(value => new Date(value)).nullable(),
  assigneeId: z.string().min(1).nullable(),
}).partial().strict();
const taskList = (client, workspaceId) => client.task.findMany({ where: { workspaceId }, orderBy: [{ status: 'asc' }, { order: 'asc' }], include: taskDetails });
async function authorizedTask(req) {
  const task = await db.task.findUnique({ where: { id: req.params.id }, select: { workspaceId: true } });
  if (!task) fail(404, 'Task not found');
  await membership(task.workspaceId, req.userId);
  return task.workspaceId;
}
// Serialize changes per workspace. Other workspaces can write concurrently.
const transaction = (workspaceId, action) => db.$transaction(async tx => {
  await tx.$queryRaw`SELECT id FROM "Workspace" WHERE id = ${workspaceId} FOR UPDATE`;
  return action(tx);
});
const room = id => 'workspace:' + id;
const publish = async (name, task, positional = false) => {
  io.to(room(task.workspaceId)).emit(name, task);
  if (positional) io.to(room(task.workspaceId)).emit('tasks_reordered', await taskList(db, task.workspaceId));
};
async function checkAssignee(tx, workspaceId, assigneeId) {
  if (assigneeId && !(await tx.membership.findUnique({ where: { workspaceId_userId: { workspaceId, userId: assigneeId } } }))) fail(400, 'Assignee must belong to this workspace');
}
async function reorder(tx, workspaceId, status, ids) {
  // Temporarily use negative indices so the uniqueness constraint holds during swaps.
  await tx.$executeRaw`UPDATE "Task" SET "order" = -1 - "order" WHERE "workspaceId" = ${workspaceId} AND status::text = ${status}`;
  for (const [order, id] of ids.entries()) await tx.task.update({ where: { id }, data: { order } });
}
const columnIds = async (tx, workspaceId, status) => (await tx.task.findMany({ where: { workspaceId, status }, orderBy: { order: 'asc' }, select: { id: true } })).map(row => row.id);
api.get('/workspaces/:id/tasks', async (req, res) => {
  await membership(req.params.id, req.userId);
  res.json(await taskList(db, req.params.id));
});
async function createTask(req, res, workspaceId, input) {
  await membership(workspaceId, req.userId);
  const { order, ...data } = taskBody.required({ title: true }).parse(input);
  const status = data.status ?? 'Pending';
  const task = await transaction(workspaceId, async tx => {
    await checkAssignee(tx, workspaceId, data.assigneeId);
    const ids = await columnIds(tx, workspaceId, status);
    const created = await tx.task.create({ data: { ...data, workspaceId, order: ids.length, completedAt: status === 'Done' ? new Date() : null }, include: taskDetails });
    if (order === undefined || order >= ids.length) return created;
    ids.splice(order, 0, created.id);
    await reorder(tx, workspaceId, status, ids);
    return tx.task.findUniqueOrThrow({ where: { id: created.id }, include: taskDetails });
  });
  await publish('task_created', task, order !== undefined);
  res.status(201).json(task);
}
api.post('/workspaces/:id/tasks', (req, res) => createTask(req, res, req.params.id, req.body));
api.post('/tasks', (req, res) => {
  const { workspaceId, ...input } = z.object({ workspaceId: z.string().min(1) }).passthrough().parse(req.body);
  return createTask(req, res, workspaceId, input);
});
api.put('/tasks/:id', async (req, res) => {
  const workspaceId = await authorizedTask(req);
  const { order, ...data } = taskBody.parse(req.body);
  const id = req.params.id;
  const task = await transaction(workspaceId, async tx => {
    const current = await tx.task.findUniqueOrThrow({ where: { id } });
    await checkAssignee(tx, workspaceId, data.assigneeId);
    const status = data.status ?? current.status;
    if (current.status !== status) {
      const target = await columnIds(tx, workspaceId, status);
      await tx.task.update({ where: { id }, data: { status, order: target.length, completedAt: status === 'Done' ? new Date() : null } });
      await reorder(tx, workspaceId, current.status, await columnIds(tx, workspaceId, current.status));
      target.splice(Math.min(order ?? target.length, target.length), 0, id);
      await reorder(tx, workspaceId, status, target);
    } else if (order !== undefined && order !== current.order) {
      const target = (await columnIds(tx, workspaceId, status)).filter(taskId => taskId !== id);
      target.splice(Math.min(order, target.length), 0, id);
      await reorder(tx, workspaceId, status, target);
    }
    return tx.task.update({ where: { id }, data, include: taskDetails });
  });
  await publish('task_updated', task, order !== undefined || data.status !== undefined);
  res.json(task);
});
api.delete('/tasks/:id', async (req, res) => {
  const workspaceId = await authorizedTask(req);
  const id = req.params.id;
  await transaction(workspaceId, async tx => {
    const task = await tx.task.delete({ where: { id } });
    await reorder(tx, workspaceId, task.status, await columnIds(tx, workspaceId, task.status));
  });
  await publish('task_deleted', { id, workspaceId }, true);
  res.sendStatus(204);
});
api.post('/tasks/:id/subtasks', async (req, res) => {
  const taskId = req.params.id;
  const workspaceId = await authorizedTask(req);
  const { title } = z.object({ title: label }).parse(req.body);
  const subtask = await db.subtask.create({ data: { taskId, title } });
  await publish('task_updated', await db.task.findUniqueOrThrow({ where: { id: taskId, workspaceId }, include: taskDetails }));
  res.status(201).json(subtask);
});
api.put('/tasks/:id/subtasks/:subtaskId', async (req, res) => {
  const taskId = req.params.id;
  await authorizedTask(req);
  const data = z.object({ isCompleted: z.boolean() }).parse(req.body);
  const subtask = await db.subtask.update({ where: { id: req.params.subtaskId, taskId }, data });
  await publish('task_updated', await db.task.findUniqueOrThrow({ where: { id: taskId }, include: taskDetails }));
  res.json(subtask);
});
api.post('/tasks/:id/comments', async (req, res) => {
  const taskId = req.params.id;
  await authorizedTask(req);
  const { content } = z.object({ content: z.string().trim().min(1).max(4000) }).parse(req.body);
  const comment = await db.comment.create({ data: { taskId, content, userId: req.userId }, include: { user: { select: { id: true, email: true } } } });
  await publish('task_updated', await db.task.findUniqueOrThrow({ where: { id: taskId }, include: taskDetails }));
  res.status(201).json(comment);
});
api.get('/workspaces/:id/analytics', async (req, res) => {
  await membership(req.params.id, req.userId);
  const tasks = await db.task.findMany({ where: { workspaceId: req.params.id }, include: { assignee: { select: { email: true } } } });
  const now = Date.now();
  const dates = Array.from({ length: 14 }, (_, index) => new Date(now - (13 - index) * 86400000).toISOString().slice(0, 10));
  const history = new Map(dates.map(date => [date, 0]));
  const assignees = new Map();
  let completedTasks = 0;
  let pendingTasks = 0;
  let overdueTasks = 0;
  for (const task of tasks) {
    if (task.status === 'Done') {
      completedTasks++;
      const date = task.completedAt?.toISOString().slice(0, 10);
      if (history.has(date)) history.set(date, history.get(date) + 1);
    } else if (task.dueDate && task.dueDate.getTime() < now) overdueTasks++;
    if (task.status === 'Pending') pendingTasks++;
    const name = task.assignee?.email ?? 'Unassigned';
    assignees.set(name, (assignees.get(name) ?? 0) + 1);
  }
  const totalTasks = tasks.length;
  res.json({ totalTasks, completedTasks, pendingTasks, overdueTasks,
    inProgressTasks: totalTasks - completedTasks - pendingTasks,
    completionPercentage: totalTasks ? Number((completedTasks * 100 / totalTasks).toFixed(2)) : 0,
    completedOverTime: [...history].map(([date, count]) => ({ date, count })),
    tasksByAssignee: [...assignees].map(([name, count]) => ({ name, count })),
  });
});
io.use((socket, next) => {
  try {
    socket.data.userId = verify(socket.handshake.auth.token ?? socket.handshake.headers.authorization?.replace(/^Bearer /i, ''));
    next();
  } catch { next(new Error('Unauthorized')); }
});
io.on('connection', socket => {
  socket.on('join_workspace', async (payload, callback) => {
    const reply = typeof callback === 'function' ? callback : () => {};
    const workspaceId = typeof payload === 'string' ? payload : payload?.workspaceId;
    if (typeof workspaceId !== 'string') return reply({ ok: false, status: 400 });
    try {
      await membership(workspaceId, socket.data.userId);
      await socket.join(room(workspaceId));
      reply({ ok: true });
    } catch (error) { reply({ ok: false, status: error.status ?? 500 }); }
  });
  socket.on('leave_workspace', workspaceId => {
    if (typeof workspaceId === 'string') socket.leave(room(workspaceId));
  });
});
api.use((_req, res) => res.status(404).json({ error: 'API route not found' }));
app.use(express.static(resolve('dist')));
app.get('/{*path}', (_req, res) => res.sendFile(resolve('dist/index.html')));
app.use((error, _req, res, _next) => {
  if (error instanceof z.ZodError) return res.status(400).json({ error: error.issues.map(issue => [issue.path.join('.'), issue.message].filter(Boolean).join(' ')).join(', ') });
  if (error.code === 'P2002') return res.status(409).json({ error: 'Record already exists' });
  if (error.code === 'P2025') return res.status(404).json({ error: 'Record not found' });
  if (error.code === 'P2003') return res.status(409).json({ error: 'A related record changed. Refresh and retry.' });
  if (error.status >= 400 && error.status < 500) return res.status(error.status).json({ error: error.message });
  console.error(error);
  res.status(500).json({ error: 'Server error' });
});
server.listen(Number(process.env.API_PORT || 3001), '0.0.0.0');
