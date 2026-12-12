const ROLE_PERMISSIONS = Object.freeze({
  public_child: [
    "workspace:read", "forums:read", "proposals:read", "proposals:create",
    "profile:read_own"
  ],
  delegate: [
    "workspace:read", "forums:read", "proposals:read", "proposals:create",
    "profile:read_own", "assembly:read", "motions:read", "members:read",
    "attendance:read_own", "debates:request", "motions:amend", "votes:cast", "records:read"
  ],
  speaker: [
    "workspace:read", "forums:read", "proposals:read", "proposals:create",
    "profile:read_own", "assembly:read", "motions:read", "members:read",
    "attendance:read_own", "debates:request", "motions:amend", "votes:cast", "records:read",
    "debates:manage", "sittings:preside"
  ],
  clerk: [
    "workspace:read", "assembly:read", "assembly:manage", "sittings:manage",
    "motions:read", "motions:manage", "members:read", "attendance:manage", "attendance:read_own",
    "records:read", "records:manage", "resolutions:manage", "assignments:manage",
    "forums:read", "proposals:read"
  ],
  coordinator: [
    "workspace:read", "forums:read", "proposals:read", "children:review",
    "delegates:verify", "concerns:triage", "safeguarding:refer", "members:read"
  ],
  stakeholder: [
    "workspace:read", "stakeholder:assignments:read", "stakeholder:updates:create"
  ],
  admin: [
    "workspace:read", "accounts:manage", "roles:manage",
    "configuration:manage", "audit:read"
  ]
});

export function getPermissions(role) {
  return ROLE_PERMISSIONS[role] ? [...ROLE_PERMISSIONS[role]] : [];
}

export function hasPermission(role, permission) {
  return ROLE_PERMISSIONS[role]?.includes(permission) ?? false;
}

export function requirePermission(permission) {
  return function permissionGuard(request, response, next) {
    if (!request.auth?.role || !hasPermission(request.auth.role, permission)) {
      return response.status(403).json({ error: "permission_denied" });
    }
    return next();
  };
}
