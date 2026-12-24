import { SymbolView } from "../../../components/ui/AppSymbol";
import { T4ModelRowContent, type T4ModelRowProps } from "./T4ModelRow.shared";

function SelectedCheckmark(props: { readonly selected: boolean }) {
  return props.selected ? (
    <SymbolView
      name="checkmark"
      size={15}
      tintColorClassName="accent-foreground"
      type="monochrome"
      weight="semibold"
    />
  ) : null;
}

export function T4ModelRow(props: T4ModelRowProps) {
  return (
    <T4ModelRowContent
      {...props}
      labelNumberOfLines={1}
      trailingSelection={<SelectedCheckmark selected={props.selected} />}
    />
  );
}
