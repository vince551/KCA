const ROLE_PERMISSIONS = Object.freeze({
  public_child: ["notifications:read_own", "consultations:respond", 
    "workspace:read", "forums:read", "proposals:read", "proposals:create",
    "profile:read_own", "documents:read"
  ],
  delegate: ["notifications:read_own", "consultations:respond", 
    "workspace:read", "forums:read", "proposals:read", "proposals:create",
    "profile:read_own", "assembly:read", "motions:read", "members:read",
    "attendance:read_own", "debates:request", "motions:amend", "votes:cast", "records:read", "documents:read", "committees:read_own", "committees:report", "petitions:create"
  ],
  speaker: ["notifications:read_own", "consultations:respond", 
    "workspace:read", "forums:read", "proposals:read", "proposals:create",
    "profile:read_own", "assembly:read", "motions:read", "members:read",
    "attendance:read_own", "debates:request", "motions:amend", "votes:cast", "records:read", "documents:read", "committees:read_own", "committees:report", "petitions:create",
    "debates:manage", "sittings:preside", "sittings:open", "motions:preside", "minutes:read", "minutes:review", "petitions:manage"
  ],
  clerk: ["notifications:read_own", "gallery:manage", "consultations:manage", 
    "workspace:read", "assembly:read", "assembly:manage", "sittings:manage",
    "motions:read", "motions:manage", "members:read", "attendance:manage", "attendance:read_own", "committees:read_own", "committees:manage",
    "records:read", "records:manage", "resolutions:manage", "assignments:manage", "stakeholder:updates:review", "documents:read", "documents:manage", "minutes:read", "minutes:manage",
    "forums:read", "proposals:read", "impact:read", "broadcast:manage", "profile:read_own", "petitions:manage", "petitions:create"],
  coordinator: ["notifications:read_own", "consultations:manage", 
    "workspace:read", "forums:read", "proposals:read", "children:review",
    "delegates:verify", "concerns:triage", "safeguarding:refer", "members:read", "impact:read", "assignments:read", "profile:read_own", "documents:read"],
  stakeholder: ["notifications:read_own", 
    "workspace:read", "stakeholder:assignments:read", "stakeholder:updates:create", "profile:read_own", "documents:read"],
  admin: ["notifications:read_own", 
    "workspace:read", "accounts:manage", "roles:manage",
    "configuration:manage", "audit:read", "impact:read", "profile:read_own", "documents:read"],
  secretariat: ["notifications:read_own", "workspace:read", "assembly:read", "gallery:manage", "minutes:read", "impact:read", "broadcast:manage", "profile:read_own", "documents:read", "petitions:manage", "petitions:create"]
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
