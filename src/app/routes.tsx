import { lazy } from "react";
import { createBrowserRouter } from "react-router";
import { RootLayout } from "./layouts/RootLayout";
import { AuthPage } from "./pages/AuthPage";
import { ProtectedRoute } from "./components/ProtectedRoute";

const DashboardPage = lazy(() => import("./pages/DashboardPage").then((module) => ({ default: module.DashboardPage })));
const ProjectsPage = lazy(() => import("./pages/ProjectsPage").then((module) => ({ default: module.ProjectsPage })));
const TasksPage = lazy(() => import("./pages/TasksPage").then((module) => ({ default: module.TasksPage })));
const AdminUsersPage = lazy(() => import("./pages/AdminUsersPage").then((module) => ({ default: module.AdminUsersPage })));
const SettingsPage = lazy(() => import("./pages/SettingsPage").then((module) => ({ default: module.SettingsPage })));
const TeamDepartmentSettingsPage = lazy(() => import("./pages/TeamDepartmentSettingsPage").then((module) => ({ default: module.TeamDepartmentSettingsPage })));
const AVSchedulePage = lazy(() => import("./pages/AVSchedulePage").then((module) => ({ default: module.AVSchedulePage })));
const QuotaPage = lazy(() => import("./pages/QuotaPage").then((module) => ({ default: module.QuotaPage })));
const UserSettingsPage = lazy(() => import("./pages/UserSettingsPage").then((module) => ({ default: module.UserSettingsPage })));
const CreateTicketPage = lazy(() => import("./pages/CreateTicketPage").then((module) => ({ default: module.CreateTicketPage })));
const EditTicketPage = lazy(() => import("./pages/EditTicketPage").then((module) => ({ default: module.EditTicketPage })));
const MyTicketsPage = lazy(() => import("./pages/MyTicketsPage").then((module) => ({ default: module.MyTicketsPage })));
const TicketAdminSettingsPage = lazy(() => import("./pages/TicketAdminSettingsPage").then((module) => ({ default: module.TicketAdminSettingsPage })));
const TicketDashboardPage = lazy(() => import("./pages/TicketDashboardPage").then((module) => ({ default: module.TicketDashboardPage })));
const TicketDetailPage = lazy(() => import("./pages/TicketDetailPage").then((module) => ({ default: module.TicketDetailPage })));
const TicketQueuePage = lazy(() => import("./pages/TicketQueuePage").then((module) => ({ default: module.TicketQueuePage })));
const TicketSlaQueuePage = lazy(() => import("./pages/TicketSlaQueuePage").then((module) => ({ default: module.TicketSlaQueuePage })));
const EwsEditorPage = lazy(() => import("./pages/EwsEditorPage").then((module) => ({ default: module.EwsEditorPage })));
const BrandModelsPage = lazy(() => import("./pages/BrandModelsPage").then((module) => ({ default: module.BrandModelsPage })));
const CreateFromEwsPage = lazy(() => import("./pages/CreateFromEwsPage").then((module) => ({ default: module.CreateFromEwsPage })));

export const router = createBrowserRouter([
  {
    path: "/",
    element: <RootLayout />,
    children: [
      {
        index: true,
        element: (
          <ProtectedRoute requiredTab="dashboard">
            <DashboardPage />
          </ProtectedRoute>
        ),
      },
      {
        path: "projects",
        element: (
          <ProtectedRoute requiredTab="projects">
            <ProjectsPage />
          </ProtectedRoute>
        ),
      },
      {
        path: "projects/new/ews",
        element: (
          <ProtectedRoute requiredTab="projects">
            <CreateFromEwsPage />
          </ProtectedRoute>
        ),
      },
      {
        path: "projects/:projectId/ews",
        element: (
          <ProtectedRoute requiredTab="projects">
            <EwsEditorPage />
          </ProtectedRoute>
        ),
      },
      {
        path: "brand-models",
        element: (
          <ProtectedRoute requiredTab="projects">
            <BrandModelsPage />
          </ProtectedRoute>
        ),
      },
      {
        path: "tasks",
        element: (
          <ProtectedRoute requiredTab="tasks">
            <TasksPage />
          </ProtectedRoute>
        ),
      },
      {
        path: "quota",
        element: (
          <ProtectedRoute requiredTab="quota">
            <QuotaPage />
          </ProtectedRoute>
        ),
      },
      {
        path: "av-schedule",
        element: (
          <ProtectedRoute requiredTab="av_schedule">
            <AVSchedulePage />
          </ProtectedRoute>
        ),
      },
      {
        path: "users",
        element: (
          <ProtectedRoute requiredRole="admin" requiredTab="users">
            <AdminUsersPage />
          </ProtectedRoute>
        ),
      },
      {
        path: "admin/users",
        element: (
          <ProtectedRoute requiredRole="admin" requiredTab="users">
            <AdminUsersPage />
          </ProtectedRoute>
        ),
      },
      {
        path: "settings",
        element: (
          <ProtectedRoute requiredRole="admin" requiredTab="workspace_settings">
            <SettingsPage />
          </ProtectedRoute>
        ),
      },
      {
        path: "my-settings",
        element: (
          <ProtectedRoute>
            <UserSettingsPage />
          </ProtectedRoute>
        ),
      },
      {
        path: "settings/team-department",
        element: (
          <ProtectedRoute requiredRoles={["admin", "team_lead"]} requiredTab="team_settings">
            <TeamDepartmentSettingsPage />
          </ProtectedRoute>
        ),
      },
      {
        path: "tickets/dashboard",
        element: (
          <ProtectedRoute requiredTab="tickets_dashboard">
            <TicketDashboardPage />
          </ProtectedRoute>
        ),
      },
      {
        path: "tickets/my",
        element: (
          <ProtectedRoute requiredTab="tickets_my">
            <MyTicketsPage />
          </ProtectedRoute>
        ),
      },
      {
        path: "tickets/queue",
        element: (
          <ProtectedRoute requiredRoles={["admin", "team_lead"]} requiredTab="tickets_queue">
            <TicketQueuePage />
          </ProtectedRoute>
        ),
      },
      {
        path: "tickets/sla",
        element: (
          <ProtectedRoute requiredRoles={["admin", "team_lead"]} requiredTab="tickets_sla">
            <TicketSlaQueuePage />
          </ProtectedRoute>
        ),
      },
      {
        path: "tickets/create",
        element: (
          <ProtectedRoute requiredTab="tickets_my">
            <CreateTicketPage />
          </ProtectedRoute>
        ),
      },
      {
        path: "tickets/:id",
        element: (
          <ProtectedRoute>
            <TicketDetailPage />
          </ProtectedRoute>
        ),
      },
      {
        path: "tickets/:id/edit",
        element: (
          <ProtectedRoute>
            <EditTicketPage />
          </ProtectedRoute>
        ),
      },
      {
        path: "settings/tickets",
        element: (
          <ProtectedRoute requiredRole="admin" requiredTab="tickets_settings">
            <TicketAdminSettingsPage />
          </ProtectedRoute>
        ),
      },
      {
        path: "auth",
        element: <AuthPage />,
      },
    ],
  },
]);
