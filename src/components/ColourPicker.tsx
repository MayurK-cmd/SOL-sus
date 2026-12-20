import { COLOURS, type Colour } from "~/engine/constants";

interface Props {
  value: Colour | null;
  onChange: (colour: Colour | null) => void;
  taken?: readonly Colour[];
  disabled?: boolean;
}

export default function ColourPicker({ value, onChange, taken = [], disabled }: Props) {
  return (
    <div className="colour-picker" role="group" aria-label="Your color">
      <div className="colour-heading">
        <strong>Your color</strong>
        <button type="button" disabled={disabled} aria-pressed={value === null} onClick={() => onChange(null)}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
            strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M3 6h3c5 0 7 12 12 12h3m-3-3 3 3-3 3M3 18h3c2 0 3-2 4-3m4-6c1-1 2-3 4-3h3m-3-3 3 3-3 3" />
          </svg>
          Random
        </button>
      </div>
      <div className="colour-options">
        {COLOURS.map(colour => {
          const reserved = taken.includes(colour);
          return (
            <button type="button" key={colour} aria-pressed={value === colour}
              disabled={disabled || reserved} title={reserved ? colour + " is taken" : colour}
              onClick={() => onChange(colour)}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={`/assets/Images/Player/${colour}/${colour.toLowerCase()}_down_walk/step1.png`}
                alt="" width="32" height="43" />
              {colour}
            </button>
          );
        })}
      </div>
    </div>
  );
}
