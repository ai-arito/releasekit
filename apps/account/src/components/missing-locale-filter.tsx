export function MissingLocaleFilter({ count, active, onChange }: {
  count: number;
  active: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <button type="button" className="missing-locale-filter" aria-pressed={active} onClick={() => onChange(!active)}>
      未翻訳あり <span className="num">{count}</span>
    </button>
  );
}
