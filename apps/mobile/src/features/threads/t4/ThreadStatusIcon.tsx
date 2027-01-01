import {
  threadStatusIcons,
  type ThreadStatusIconName,
} from "@t3tools/client-runtime/t4/thread-status-icons";
import Svg, { Path } from "react-native-svg";
import { useResolveClassNames } from "uniwind";

export function ThreadStatusIcon({
  name,
  colorClassName = "text-foreground-muted",
}: {
  readonly name: ThreadStatusIconName;
  readonly colorClassName?: string;
}) {
  const { color } = useResolveClassNames(colorClassName);
  return (
    <Svg
      width={16}
      height={16}
      viewBox="0 0 20 20"
      color={typeof color === "string" ? color : "currentColor"}
      fill="none"
      strokeLinecap="round"
      strokeLinejoin="round"
      accessible={false}
    >
      {threadStatusIcons[name].map((layer) => (
        <Path key={layer.d} {...layer} />
      ))}
    </Svg>
  );
}
