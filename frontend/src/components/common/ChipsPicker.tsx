/** Several of a list, in order — each a chip (× takes it off) and a select
 * to add another; as the Sources picker, but it can be left empty. */
export interface ChipOption {
  id: string;
  /** In the select (may be indented to show a tree). */
  label: string;
  /** On its chip (default: the label, trimmed). */
  chip?: string;
}

export function ChipsPicker({
  options,
  value,
  onChange,
  noun,
  emptyText,
}: {
  options: ChipOption[];
  value: string[];
  onChange: (ids: string[]) => void;
  /** "operational mode", "scan" — for the labels. */
  noun: string;
  /** The select's first line with none picked. */
  emptyText?: string;
}) {
  const byId = new Map(options.map((o) => [o.id, o]));
  const rest = options.filter((o) => !value.includes(o.id));
  const name = (id: string) => byId.get(id)?.chip ?? byId.get(id)?.label.trim() ?? "?";
  return (
    <span className="sources-picker">
      {value.map((id) => (
        <span key={id} className="source-chip">
          {name(id)}
          <button type="button" className="link-button" aria-label={`Remove ${name(id)}`} onClick={() => onChange(value.filter((v) => v !== id))}>
            ×
          </button>
        </span>
      ))}
      {rest.length > 0 && (
        <select value="" aria-label={value.length ? `Add another ${noun}` : noun.charAt(0).toUpperCase() + noun.slice(1)} onChange={(e) => e.target.value && onChange([...value, e.target.value])}>
          <option value="">{value.length ? `+ another ${noun}…` : (emptyText ?? `— None — (pick one…)`)}</option>
          {rest.map((o) => (
            <option key={o.id} value={o.id}>
              {o.label}
            </option>
          ))}
        </select>
      )}
    </span>
  );
}
