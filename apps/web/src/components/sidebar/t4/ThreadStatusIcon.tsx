import {
  threadStatusIcons,
  type ThreadStatusIconName,
} from "@t3tools/client-runtime/t4/thread-status-icons";
import type { ComponentProps } from "react";

import { useMediaQuery } from "../../../hooks/useMediaQuery";
import {
  AlarmClockFilledIcon,
  CircleAlertFilledIcon,
  CircleCheckFilledIcon,
  CircleHelpFilledIcon,
  ShieldAlertFilledIcon,
  UserAlertFilledIcon,
  UserFilledIcon,
  type Icon,
} from "../../Icons";

const solid: Partial<Record<ThreadStatusIconName, Icon>> = {
  done: CircleCheckFilledIcon,
  failed: CircleAlertFilledIcon,
  input: CircleHelpFilledIcon,
  approval: ShieldAlertFilledIcon,
  action: UserAlertFilledIcon,
  request: UserFilledIcon,
  woke: AlarmClockFilledIcon,
};

export function ThreadStatusIcon({
  name,
  ...props
}: ComponentProps<"svg"> & { name: ThreadStatusIconName }) {
  const highContrast = useMediaQuery("(prefers-contrast: more), (forced-colors: active)");
  const FilledIcon = highContrast ? solid[name] : undefined;
  const hidden = props["aria-label"] ? undefined : true;
  if (FilledIcon) return <FilledIcon aria-hidden={hidden} width={16} height={16} {...props} />;
  return (
    <svg
      aria-hidden={hidden}
      width={16}
      height={16}
      viewBox="0 0 20 20"
      fill="none"
      strokeLinecap="round"
      strokeLinejoin="round"
      {...props}
    >
      {threadStatusIcons[name].map((layer) => (
        <path key={layer.d} {...layer} />
      ))}
    </svg>
  );
}
