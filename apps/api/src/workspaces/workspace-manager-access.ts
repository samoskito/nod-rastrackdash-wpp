import type { CurrentWorkspaceDto } from "@wpptrack/shared";
import type { AuthenticatedUser } from "../auth/session.types";

/**
 * Who manages a workspace "owner or admin only" area, and how:
 * - "owner" / "admin": the member's own session with that role;
 * - "platform_support": the platform_owner in support access to THIS
 *   workspace (he controls the whole platform, so he always has at least the
 *   owner/admin powers).
 * Support access of any other platform role (platform_operator) and every
 * other member role get null, exactly as before.
 */
export type WorkspaceManagerVia = "owner" | "admin" | "platform_support";

export function isPlatformSupportSession(
  authenticated: Pick<AuthenticatedUser, "supportContext">,
  workspace: Pick<CurrentWorkspaceDto, "accessMode">,
): boolean {
  return (
    workspace.accessMode === "platform_support" ||
    Boolean(authenticated.supportContext)
  );
}

export function isPlatformOwnerSupport(
  authenticated: Pick<AuthenticatedUser, "supportContext"> & {
    user: Pick<AuthenticatedUser["user"], "platformRole">;
  },
  workspace: Pick<CurrentWorkspaceDto, "id" | "accessMode">,
): boolean {
  return (
    isPlatformSupportSession(authenticated, workspace) &&
    authenticated.user.platformRole === "platform_owner" &&
    authenticated.supportContext?.workspaceId === workspace.id
  );
}

export function workspaceManagerVia(
  authenticated: Pick<AuthenticatedUser, "supportContext"> & {
    user: Pick<AuthenticatedUser["user"], "platformRole">;
  },
  workspace: Pick<CurrentWorkspaceDto, "id" | "accessMode" | "role">,
): WorkspaceManagerVia | null {
  if (isPlatformSupportSession(authenticated, workspace)) {
    return isPlatformOwnerSupport(authenticated, workspace)
      ? "platform_support"
      : null;
  }

  return workspace.role === "owner" || workspace.role === "admin"
    ? workspace.role
    : null;
}
