# HyperForce Kanban

A real-time task board with React, Redux Toolkit, Tailwind CSS, @hello-pangea/dnd, Recharts, Express, Socket.io, PostgreSQL, and Prisma.

## Run locally

Requires Node.js 20+ and PostgreSQL. Start the included local database with Docker Compose or point DATABASE_URL to an existing database.

```bash
docker compose up -d
cp .env.example .env
node -e 'console.log(require("node:crypto").randomBytes(32).toString("hex"))'
# Set JWT_SECRET in .env to the generated value.
npm ci
npx prisma generate
npm run db:deploy
npm run dev
```

Open http://localhost:5173 and register. Create a workspace and add tasks. Teammates must register before an admin can invite their email. Workspace roles are scoped to memberships. Members can manage shared tasks. Admins can also add teammates. Task descriptions support Markdown preview. Date-only deadlines are stored at midnight UTC.

For a single production process, apply the database migration, run npm run build, and run npm start. Express serves the built frontend and the API on port 3001 by default. PORT or API_PORT sets the production port.

## API

Send Authorization: Bearer TOKEN on all workspace and task routes. Register and login accept email and password.

| Method | Route | Purpose |
| --- | --- | --- |
| POST | /api/auth/register | Create an account and return a JWT |
| POST | /api/auth/login | Return a JWT and user |
| GET / POST | /api/workspaces | List memberships or create a workspace |
| GET | /api/workspaces/:id/members | List workspace members |
| POST | /api/workspaces/:id/invite | Add a registered user by email and role, admin only |
| GET / POST | /api/workspaces/:id/tasks | Read or create tasks |
| PUT / DELETE | /api/tasks/:id | Edit, reorder, move, or delete a task |
| POST | /api/tasks/:id/subtasks | Add a checklist item |
| PUT | /api/tasks/:id/subtasks/:subtaskId | Toggle a checklist item |
| POST | /api/tasks/:id/comments | Add a comment |
| GET | /api/workspaces/:id/analytics | Totals, overdue tasks, recent completions, and assignee distribution |

Task statuses are Pending, Processing and Done. The latter two display as In Progress and Completed on the board. Socket.io accepts the JWT as auth.token. Emit join_workspace with the workspace ID and listen for task_created, task_updated and task_deleted. Positional updates also send tasks_reordered with the current workspace snapshot.

The backend locks the workspace row while changing positions and enforces a database uniqueness constraint on (workspaceId, status, order). Analytics aggregate the latest completion of tasks currently marked Done over the previous 14 UTC dates.
