// 0.40 (feedback 3): the shape your profile picture is cut to, everywhere it shows.
export const AVATAR_SHAPES = [
  'rounded',
  'circle',
  'square',
  'hexagon',
  'diamond',
  'shield',
  'star',
  'heart',
  'flower',
  'blob',
] as const;
export type AvatarShape = (typeof AVATAR_SHAPES)[number];
export const AVATAR_SHAPE_LABELS: Record<AvatarShape, string> = {
  rounded: 'Rounded',
  circle: 'Circle',
  square: 'Square',
  hexagon: 'Hexagon',
  diamond: 'Diamond',
  shield: 'Shield',
  star: 'Star',
  heart: 'Heart',
  flower: 'Flower',
  blob: 'Blob',
};
export const isAvatarShape = (value: unknown): value is AvatarShape =>
  typeof value === 'string' && (AVATAR_SHAPES as readonly string[]).includes(value);
