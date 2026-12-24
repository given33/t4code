import { RadioIndicator } from "../../../components/ui/RadioIndicator";
import { T4ModelRowContent, type T4ModelRowProps } from "./T4ModelRow.shared";

export function T4ModelRow(props: T4ModelRowProps) {
  return (
    <T4ModelRowContent
      {...props}
      labelNumberOfLines={2}
      minimumHeight={48}
      leadingSelection={<RadioIndicator selected={props.selected} />}
    />
  );
}
