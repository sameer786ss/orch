import type { ComponentProps } from "react";
import { Slider as SliderPrimitive } from "radix-ui";

interface SliderProps extends Omit<ComponentProps<typeof SliderPrimitive.Root>, "value" | "defaultValue" | "onValueChange"> {
  value: number;
  min?: number;
  max?: number;
  step?: number;
  marks?: readonly string[];
  onValueChange: (value: number) => void;
}

export function Slider({ value, min = 0, max = 100, step = 1, marks, onValueChange, className, ...props }: SliderProps) {
  return (
    <div className={className ? `slider ${className}` : "slider"}>
      <SliderPrimitive.Root
        className="slider-input"
        min={min}
        max={max}
        step={step}
        value={[value]}
        onValueChange={([next]) => next !== undefined && onValueChange(next)}
        {...props}
      >
        <SliderPrimitive.Track className="slider-track">
          <SliderPrimitive.Range className="slider-range" />
        </SliderPrimitive.Track>
        <SliderPrimitive.Thumb className="slider-thumb" />
      </SliderPrimitive.Root>
      {marks && (
        <div className="slider-marks" aria-hidden="true">
          {marks.map((mark) => (
            <span key={mark}>{mark}</span>
          ))}
        </div>
      )}
    </div>
  );
}
