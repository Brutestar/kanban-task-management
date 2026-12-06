import { configureStore, createSlice } from '@reduxjs/toolkit';
const board = createSlice({
  name: 'board', initialState: { workspaceId: null, tasks: [] },
  reducers: {
    selectWorkspace: (state, { payload }) => ({ workspaceId: payload, tasks: [] }),
    replaceTasks(state, { payload }) {
      if (state.workspaceId === payload.workspaceId) state.tasks = payload.tasks;
    },
    upsertTask(state, { payload }) {
      if (state.workspaceId !== payload.workspaceId) return;
      const index = state.tasks.findIndex(task => task.id === payload.id);
      if (index === -1) state.tasks.push(payload);
      else state.tasks[index] = payload;
    },
    removeTask(state, { payload }) {
      if (state.workspaceId === payload.workspaceId) state.tasks = state.tasks.filter(task => task.id !== payload.id);
    },
    moveTask(state, { payload }) {
      const task = state.tasks.find(item => item.id === payload.id);
      if (!task) return;
      const previous = task.status;
      const column = status => state.tasks.filter(item => item.id !== task.id && item.status === status).sort((a, b) => a.order - b.order);
      const target = column(payload.status);
      task.status = payload.status;
      target.splice(payload.order, 0, task);
      target.forEach((item, index) => { item.order = index; });
      if (previous !== payload.status) column(previous).forEach((item, index) => { item.order = index; });
    },
  },
});
export const { selectWorkspace, replaceTasks, upsertTask, removeTask, moveTask } = board.actions;
export const store = configureStore({ reducer: { board: board.reducer } });
export async function api(path, token, method = 'GET', body) {
  const response = await fetch('/api' + path, { method, headers: {
    ...(token ? { Authorization: 'Bearer ' + token } : {}),
    ...(body ? { 'Content-Type': 'application/json' } : {}),
  }, body: body ? JSON.stringify(body) : undefined });
  if (response.status === 204) return;
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(result.error ?? 'Unable to connect to the API'), { status: response.status });
  return result;
}
