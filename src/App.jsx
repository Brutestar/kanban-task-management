import { useCallback, useEffect, useRef, useState } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import { DragDropContext, Draggable, Droppable } from '@hello-pangea/dnd';
import { BarChart3, CalendarDays, CheckCircle2, Circle, ClipboardList, Flag, GripVertical, LayoutGrid, LogOut, MessageSquare, Plus, UserPlus, X } from 'lucide-react';
import { io } from 'socket.io-client';
import Markdown from 'react-markdown';
import { CartesianGrid, Cell, Legend, Line, LineChart, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { api, moveTask, removeTask, replaceTasks, selectWorkspace, upsertTask } from './store';

const columns = [['Pending', 'Pending'], ['Processing', 'In Progress'], ['Done', 'Completed']];
const priorities = ['Low', 'Medium', 'High', 'Urgent'];
const colors = ['#6555ea', '#31a48e', '#f2ac50', '#4b8ce8', '#ec7094'];
const tally = (tasks, status) => tasks.filter(task => task.status === status).length;
const dateLabel = value => new Date(value).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

function Brand() { return <div className="brand"><span><LayoutGrid size={20}/></span>HyperForce</div>; }
function Auth({ onSession }) {
  const [register, setRegister] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit(event) {
    event.preventDefault(); setError(''); setBusy(true);
    try { onSession(await api('/auth/' + (register ? 'register' : 'login'), null, 'POST', Object.fromEntries(new FormData(event.currentTarget)))); }
    catch (failure) { setError(failure.message); }
    finally { setBusy(false); }
  }
  return <main className="auth-screen"><section className="auth-card"><Brand/><h1>{register ? 'Create your account' : 'Sign in to your board'}</h1><p className="muted">Manage tasks and track progress with your team.</p><form onSubmit={submit} className="form-stack"><label>Email<input required name="email" type="email" autoComplete="email" placeholder="you@example.com"/></label><label>Password<input required minLength={register ? 8 : undefined} name="password" type="password" autoComplete={register ? 'new-password' : 'current-password'}/></label>{error && <p className="error" role="alert">{error}</p>}<button className="primary" disabled={busy}>{register ? 'Create account' : 'Sign in'}</button></form><button className="link" onClick={() => { setRegister(!register); setError(''); }}>{register ? 'Already registered? Sign in' : 'New here? Create an account'}</button></section></main>;
}
function Modal({ title, close, children }) {
  const ref = useRef(null);
  useEffect(() => { const dialog = ref.current; dialog.showModal(); return () => dialog.close(); }, []);
  return <dialog ref={ref} onCancel={event => { event.preventDefault(); close(); }}><div className="modal-head"><h2>{title}</h2><button type="button" className="icon" onClick={close} aria-label="Close"><X size={20}/></button></div>{children}</dialog>;
}
function WorkspaceForm({ mode, close, save }) {
  const invite = mode === 'invite';
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return <Modal title={invite ? 'Invite a teammate' : 'Create workspace'} close={close}><form className="form-stack" onSubmit={async event => {
    event.preventDefault(); setBusy(true); setError('');
    try { await save(Object.fromEntries(new FormData(event.currentTarget))); close(); }
    catch (failure) { setError(failure.message); } finally { setBusy(false); }
  }}><label>{invite ? 'Registered email' : 'Workspace name'}<input required name={invite ? 'email' : 'name'} type={invite ? 'email' : 'text'} maxLength={invite ? 254 : 160}/></label>{invite && <label>Workspace role<select name="role"><option>Member</option><option>Admin</option></select></label>}{error && <p role="alert" className="error">{error}</p>}<button className="primary" disabled={busy}>{invite ? 'Add teammate' : 'Create workspace'}</button></form></Modal>;
}
function Stats({ tasks }) {
  const completed = tally(tasks, 'Done');
  const data = [[ClipboardList, 'Total tasks', tasks.length], [CheckCircle2, 'Completed', completed], [Circle, 'Pending', tally(tasks, 'Pending')], [Flag, 'Completion rate', (tasks.length ? Number((completed * 100 / tasks.length).toFixed(2)) : 0) + '%']];
  return <div className="stats">{data.map(([Icon, label, value]) => <section key={label} className="stat"><span className="stat-icon"><Icon size={18}/></span><div><p>{label}</p><strong>{value}</strong></div></section>)}</div>;
}
function Charts({ analytics }) {
  if (!analytics) return <p className="muted">Loading analytics…</p>;
  return <><p className="muted mb-4">{analytics.inProgressTasks} in progress · {analytics.overdueTasks} overdue</p><div className="charts">
    <section><h2>Tasks completed</h2><p className="muted">Last 14 days · UTC</p><ResponsiveContainer width="100%" height={260}><LineChart data={analytics.completedOverTime} margin={{ top: 20, right: 15, left: -25, bottom: 0 }}><CartesianGrid stroke="#e9e8f1" vertical={false}/><XAxis dataKey="date" tickFormatter={date => date.slice(5)} tick={{ fontSize: 11 }}/><YAxis allowDecimals={false}/><Tooltip/><Line type="monotone" dataKey="count" name="Completed tasks" stroke={colors[0]} strokeWidth={3}/></LineChart></ResponsiveContainer></section>
    <section><h2>Tasks by assignee</h2>{analytics.tasksByAssignee.length ? <ResponsiveContainer width="100%" height={260}><PieChart><Pie data={analytics.tasksByAssignee} dataKey="count" nameKey="name" innerRadius={54} outerRadius={84} paddingAngle={2}>{analytics.tasksByAssignee.map((item, index) => <Cell key={item.name} fill={colors[index % colors.length]}/>)}</Pie><Tooltip/><Legend/></PieChart></ResponsiveContainer> : <p className="muted mt-8">Add tasks to see the distribution.</p>}</section>
  </div></>;
}
function Board({ tasks, open, drop, busy }) {
  return <DragDropContext onDragEnd={drop}><div className="kanban">{columns.map(([status, title]) => <section className="column" key={status}>
    <header><span className={'status-dot ' + status}/><h2>{title}</h2><span className="count">{tally(tasks, status)}</span><button className="icon ml-auto" aria-label={'Add task to ' + title} onClick={() => open({ status })}><Plus size={18}/></button></header>
    <Droppable droppableId={status}>{(area, state) => <div className={'dropzone ' + (state.isDraggingOver ? 'over' : '')} ref={area.innerRef} {...area.droppableProps}>
      {tasks.filter(task => task.status === status).sort((a, b) => a.order - b.order).map((task, index) => <Draggable key={task.id} draggableId={task.id} index={index} isDragDisabled={busy}>{item => <article ref={item.innerRef} {...item.draggableProps} className="task">
        <div className="flex items-center justify-between"><span className={'priority ' + task.priority}>{task.priority}</span><span className="grip" {...item.dragHandleProps} aria-label={'Drag ' + task.title}><GripVertical size={17}/></span></div>
        <button className="task-title" onClick={() => open({ id: task.id })}>{task.title}</button>
        {task.description && <p className="task-preview">{task.description}</p>}
        <div className="task-meta">{task.dueDate && <span className={task.status !== 'Done' && new Date(task.dueDate) < new Date() ? 'late' : ''}><CalendarDays size={14}/>{dateLabel(task.dueDate)}</span>}{task.subtasks.length > 0 && <span><CheckCircle2 size={14}/>{task.subtasks.filter(item => item.isCompleted).length}/{task.subtasks.length}</span>}{task.comments.length > 0 && <span><MessageSquare size={14}/>{task.comments.length}</span>}{task.assignee && <span className="avatar ml-auto" title={task.assignee.email}>{task.assignee.email.slice(0, 2).toUpperCase()}</span>}</div>
      </article>}</Draggable>)}
      {area.placeholder}{!tally(tasks, status) && !state.isDraggingOver && <button className="empty-column" onClick={() => open({ status })}><Plus size={16}/> Add a task</button>}
    </div>}</Droppable>
  </section>)}</div></DragDropContext>;
}
function TaskEditor({ task, initialStatus, members, close, save, remove, child }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState(false);
  const [description, setDescription] = useState(task?.description ?? '');
  async function perform(action) {
    setBusy(true); setError('');
    try { await action(); } catch (failure) { setError(failure.message); } finally { setBusy(false); }
  }
  const addChild = (event, type, field) => {
    event.preventDefault();
    const form = event.currentTarget;
    const body = Object.fromEntries(new FormData(form));
    if (!body[field]?.trim()) return;
    perform(async () => { await child(type, 'POST', body); form.reset(); });
  };
  return <Modal title={task ? 'Task details' : 'New task'} close={close}>
    <form className="form-stack" onSubmit={event => {
      event.preventDefault();
      const data = Object.fromEntries(new FormData(event.currentTarget));
      perform(async () => {
        await save({ ...data, description, assigneeId: data.assigneeId || null, dueDate: data.dueDate ? new Date(data.dueDate).toISOString() : null });
        close();
      });
    }}>
      <label>Title<input name="title" defaultValue={task?.title} required maxLength={160}/></label>
      <div><div className="flex items-center justify-between mb-1"><label htmlFor="description">Description</label><button type="button" className="link" onClick={() => setPreview(!preview)}>{preview ? 'Edit Markdown' : 'Preview Markdown'}</button></div>{preview ? <div className="markdown"><Markdown>{description || 'No description yet.'}</Markdown></div> : <textarea id="description" placeholder="Use Markdown for formatting" value={description} onChange={event => setDescription(event.target.value)} maxLength={20000}/>}</div>
      <div className="form-grid"><label>Status<select name="status" defaultValue={task?.status ?? initialStatus}>{columns.map(([value, title]) => <option key={value} value={value}>{title}</option>)}</select></label><label>Priority<select name="priority" defaultValue={task?.priority ?? 'Medium'}>{priorities.map(value => <option key={value}>{value}</option>)}</select></label><label>Due date (UTC)<input name="dueDate" type="date" defaultValue={task?.dueDate?.slice(0, 10)}/></label><label>Assignee<select name="assigneeId" defaultValue={task?.assigneeId ?? ''}><option value="">Unassigned</option>{members.map(member => <option key={member.id} value={member.id}>{member.email}</option>)}</select></label></div>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="flex items-center justify-between gap-3"><button className="primary" disabled={busy}>{task ? 'Save changes' : 'Create task'}</button>{task && <button type="button" className="danger" disabled={busy} onClick={() => { if (window.confirm('Delete this task and its checklist and comments?')) perform(async () => { await remove(); close(); }); }}>Delete task</button>}</div>
    </form>
    {task && <div className="details"><h3>Checklist</h3>{task.subtasks.map(item => <label className="check" key={item.id}><input type="checkbox" checked={item.isCompleted} disabled={busy} onChange={event => perform(() => child('subtasks/' + item.id, 'PUT', { isCompleted: event.target.checked }))}/>{item.title}</label>)}<form className="inline-form" onSubmit={event => addChild(event, 'subtasks', 'title')}><input name="title" aria-label="Checklist item" placeholder="Add checklist item" maxLength={160} required/><button className="secondary" disabled={busy}>Add</button></form><h3>Comments</h3>{task.comments.map(item => <article className="comment" key={item.id}><strong>{item.user.email}</strong><small>{dateLabel(item.createdAt)}</small><p>{item.content}</p></article>)}<form className="inline-form" onSubmit={event => addChild(event, 'comments', 'content')}><input name="content" aria-label="Comment" placeholder="Write a comment" maxLength={4000} required/><button className="secondary" disabled={busy}>Post</button></form></div>}
  </Modal>;
}
function Workspace({ session, logout }) {
  const token = session.token;
  const dispatch = useDispatch();
  const tasks = useSelector(state => state.board.tasks);
  const [workspaces, setWorkspaces] = useState([]);
  const [workspaceId, setWorkspaceId] = useState(null);
  const [members, setMembers] = useState([]);
  const [analytics, setAnalytics] = useState(null);
  const [view, setView] = useState('board');
  const [modal, setModal] = useState(null);
  const [editor, setEditor] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [moving, setMoving] = useState(false);
  const [live, setLive] = useState(false);
  const current = workspaces.find(item => item.id === workspaceId);
  const path = '/workspaces/' + workspaceId;
  const report = useCallback(failure => {
    if (failure.status === 401) logout();
    else setError(failure.message);
  }, [logout]);
  function activate(id) {
    dispatch(selectWorkspace(id)); setWorkspaceId(id); setAnalytics(null); setMembers([]); setEditor(null); setError('');
  }
  useEffect(() => {
    let active = true;
    api('/workspaces', token).then(items => {
      if (!active) return;
      setWorkspaces(items);
      if (items.length) { dispatch(selectWorkspace(items[0].id)); setWorkspaceId(items[0].id); }
    }).catch(report).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [token, dispatch, report]);
  const sync = useCallback(async () => {
    const items = await api(path + '/tasks', token);
    dispatch(replaceTasks({ workspaceId, tasks: items }));
  }, [path, token, dispatch, workspaceId]);
  useEffect(() => {
    if (!workspaceId) return;
    let active = true;
    sync().catch(report);
    api(path + '/members', token).then(items => { if (active) setMembers(items); }).catch(report);
    const socket = io({ auth: { token }, autoConnect: false });
    socket.on('connect', () => {
      socket.emit('join_workspace', workspaceId, result => {
        if (!active) return;
        setLive(result.ok);
        if (result.ok) sync().catch(report);
      });
    });
    socket.on('disconnect', () => setLive(false));
    socket.on('connect_error', () => setLive(false));
    socket.on('task_created', task => dispatch(upsertTask(task)));
    socket.on('task_updated', task => dispatch(upsertTask(task)));
    socket.on('task_deleted', task => dispatch(removeTask(task)));
    socket.on('tasks_reordered', items => dispatch(replaceTasks({ workspaceId, tasks: items })));
    socket.connect();
    return () => { active = false; socket.disconnect(); setLive(false); };
  }, [workspaceId, path, token, dispatch, sync, report]);
  useEffect(() => {
    if (!workspaceId || view !== 'analytics') return;
    let active = true;
    api(path + '/analytics', token).then(data => { if (active) setAnalytics(data); }).catch(report);
    return () => { active = false; };
  }, [workspaceId, view, path, token, tasks, report]);
  async function drop({ destination, source, draggableId }) {
    if (!destination || (destination.droppableId === source.droppableId && destination.index === source.index)) return;
    const change = { status: destination.droppableId, order: destination.index };
    dispatch(moveTask({ id: draggableId, ...change })); setMoving(true); setError('');
    try { await api('/tasks/' + draggableId, token, 'PUT', change); }
    catch (failure) { report(failure); }
    finally { await sync().catch(report); setMoving(false); }
  }
  const task = editor?.id ? tasks.find(item => item.id === editor.id) : null;
  return <div className="layout"><aside><Brand/><p className="nav-label">WORKSPACES</p><label className="sr-only" htmlFor="workspace">Current workspace</label><select id="workspace" value={workspaceId ?? ''} onChange={event => activate(event.target.value)}>{!workspaceId && <option value="">Choose a workspace</option>}{workspaces.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select><button className="secondary new-workspace" onClick={() => setModal('workspace')}><Plus size={16}/> New workspace</button><nav aria-label="Workspace views"><button aria-current={view === 'board' ? 'page' : undefined} onClick={() => setView('board')}><LayoutGrid size={18}/> Board</button><button aria-current={view === 'analytics' ? 'page' : undefined} onClick={() => setView('analytics')}><BarChart3 size={18}/> Analytics</button></nav><div className="user"><span title={session.user.email}>{session.user.email}</span><button className="icon" aria-label="Sign out" onClick={logout}><LogOut size={18}/></button></div></aside>
  <main className="main"><header className="topbar"><div>{current ? <><span>{current.name}</span><span className="role">{current.role}</span></> : <span>Workspaces</span>}</div>{current && <div className="flex items-center gap-3"><span className={'live ' + (live ? 'connected' : '')}>{live ? 'Live' : 'Offline'}</span>{current.role === 'Admin' && <button className="secondary" onClick={() => setModal('invite')}><UserPlus size={16}/> Invite</button>}</div>}</header><div className="content">
  {error && <p className="error mb-4" role="alert">{error} <button className="link" onClick={() => setError('')}>Dismiss</button></p>}
  {loading ? <p className="muted">Loading workspaces…</p> : !current ? <section className="empty-state"><LayoutGrid size={38}/><h1>Set up your first workspace</h1><p className="muted">Create a shared board for your team's tasks.</p><button className="primary" onClick={() => setModal('workspace')}><Plus size={18}/> Create workspace</button><button className="link" onClick={() => api('/workspaces', token).then(items => { setWorkspaces(items); if (items.length) activate(items[0].id); }).catch(report)}>Refresh team invitations</button></section> : <><div className="page-head"><div><h1>{view === 'board' ? 'Task board' : 'Analytics'}</h1><p className="muted">{view === 'board' ? 'Organize work and move tasks as they progress.' : 'Track team progress and task distribution.'}</p></div>{view === 'board' && <button className="primary" onClick={() => setEditor({ status: 'Pending' })}><Plus size={18}/> New task</button>}</div><Stats tasks={tasks}/>{view === 'board' ? <Board tasks={tasks} open={setEditor} drop={drop} busy={moving}/> : <Charts analytics={analytics}/>}</>}
  </div></main>
  {modal && <WorkspaceForm mode={modal} close={() => setModal(null)} save={async body => {
    if (modal === 'invite') {
      const member = await api(path + '/invite', token, 'POST', body);
      setMembers(items => [...items.filter(item => item.id !== member.id), member]);
    } else {
      const item = await api('/workspaces', token, 'POST', body);
      setWorkspaces(items => [...items, item]); activate(item.id); setView('board');
    }
  }}/>}
  {editor && (!editor.id || task) && <TaskEditor key={editor.id ?? editor.status} task={task} initialStatus={editor.status} members={members} close={() => setEditor(null)} save={async data => {
    const saved = await api(task ? '/tasks/' + task.id : path + '/tasks', token, task ? 'PUT' : 'POST', data);
    dispatch(upsertTask(saved)); await sync();
  }} remove={async () => { await api('/tasks/' + task.id, token, 'DELETE'); dispatch(removeTask(task)); await sync(); }} child={async (suffix, method, body) => { await api('/tasks/' + task.id + '/' + suffix, token, method, body); await sync(); }}/>}
  </div>;
}
export default function App() {
  const [session, setSession] = useState(() => {
    try { return JSON.parse(sessionStorage.getItem('hyperforce.session')); } catch { return null; }
  });
  const authenticate = useCallback(value => { sessionStorage.setItem('hyperforce.session', JSON.stringify(value)); setSession(value); }, []);
  const logout = useCallback(() => { sessionStorage.removeItem('hyperforce.session'); setSession(null); }, []);
  return session ? <Workspace session={session} logout={logout}/> : <Auth onSession={authenticate}/>;
}
