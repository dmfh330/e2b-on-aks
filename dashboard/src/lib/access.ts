export const roles = ["Viewer", "Operator", "Administrator"] as const;
export type Role = (typeof roles)[number];
export type Access = { mode: "token" | "entra"; role: Role; buildControl: boolean };

export function permits(role: Role, minimum: Role): boolean {
  return roles.includes(minimum) && roles.indexOf(role) >= roles.indexOf(minimum);
}
