import type { ViewStyle } from 'react-native';

export type StackPosition = 'single' | 'top' | 'middle' | 'bottom';

export const SEGMENT_OUTER = 28;
export const SEGMENT_INNER = 8;

export function stackPosition(index: number, count: number): StackPosition {
  if (count <= 1) return 'single';
  if (index === 0) return 'top';
  if (index === count - 1) return 'bottom';
  return 'middle';
}

export function stackShape(
  position: StackPosition,
  outer = SEGMENT_OUTER,
  inner = SEGMENT_INNER,
): Pick<
  ViewStyle,
  | 'borderTopLeftRadius'
  | 'borderTopRightRadius'
  | 'borderBottomLeftRadius'
  | 'borderBottomRightRadius'
> {
  switch (position) {
    case 'single':
      return {
        borderTopLeftRadius: outer,
        borderTopRightRadius: outer,
        borderBottomLeftRadius: outer,
        borderBottomRightRadius: outer,
      };
    case 'top':
      return {
        borderTopLeftRadius: outer,
        borderTopRightRadius: outer,
        borderBottomLeftRadius: inner,
        borderBottomRightRadius: inner,
      };
    case 'middle':
      return {
        borderTopLeftRadius: inner,
        borderTopRightRadius: inner,
        borderBottomLeftRadius: inner,
        borderBottomRightRadius: inner,
      };
    case 'bottom':
      return {
        borderTopLeftRadius: inner,
        borderTopRightRadius: inner,
        borderBottomLeftRadius: outer,
        borderBottomRightRadius: outer,
      };
  }
}
