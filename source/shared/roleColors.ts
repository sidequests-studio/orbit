// 0.81 (Day 1, gap day): the colours a role can have. The host keeps the name; each theme sets the shade
// (`--role-<name>` in client/skin.css), so a name stays readable on every theme's surfaces.
export const ROLE_COLORS = [
  'red',
  'orange',
  'amber',
  'yellow',
  'lime',
  'green',
  'teal',
  'cyan',
  'blue',
  'indigo',
  'violet',
  'pink',
] as const;
export type RoleColor = (typeof ROLE_COLORS)[number];
