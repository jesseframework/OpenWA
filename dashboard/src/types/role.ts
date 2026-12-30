// Role types for RBAC
export type UserRole = 'admin' | 'operator' | 'viewer';

export interface RoleContextType {
  role: UserRole | null;
  setRole: (role: UserRole | null) => void;
  isAdmin: boolean;
  isOperator: boolean;
  isViewer: boolean;
  canWrite: boolean;
  /** Engine the gateway runs, as POST /auth/validate reported it; null until it has answered. */
  engineType: string | null;
  setEngineType: (engineType: string | null) => void;
  /** Whether the key is restricted to selected sessions, so the cross-session routes refuse it. */
  scoped: boolean;
  setScoped: (scoped: boolean) => void;
  /**
   * Whether the key is tenant-confined. A tenant key reads as `scoped` (it resolves to its tenant's
   * sessions) but may still create and manage its OWN sessions, so the UI uses this to keep session
   * creation/management available to tenant operators and admins. A genuinely session-scoped key
   * (explicit allowedSessions, no tenant) has this false and stays confined.
   */
  tenant: boolean;
  setTenant: (tenant: boolean) => void;
}
