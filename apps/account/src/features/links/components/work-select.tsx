import { Selector } from "@astryxdesign/core/Selector";
import { WorkPages } from "../../../components/work-pages";

type Work = { id: string; name: string };

export function WorkSelect({ works, value, disabled, onChange, unknownWork, name }: {
  works: readonly Work[];
  value: string;
  disabled: boolean;
  onChange: (id: string) => void;
  unknownWork?: string;
  name?: string;
}) {
  const selected = value && works.find(work => work.id === value);
  return <WorkPages works={works}>{page => {
    const options = [{ value: "", label: "作品なし" }];
    if (unknownWork) options.push({ value: unknownWork, label: "閲覧できない作品" });
    if (selected && !page.includes(selected)) options.push({ value: selected.id, label: selected.name });
    for (const work of page) options.push({ value: work.id, label: work.name });
    return <Selector label="作品" isLabelHidden value={value} options={options}
      onChange={onChange} isDisabled={disabled} htmlName={name} />;
  }}</WorkPages>;
}
