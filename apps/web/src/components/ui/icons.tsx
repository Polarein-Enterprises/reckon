/*
 * Reckon icon set. Drawn by hand on a 20 × 20 grid, 1.6 stroke, round caps and joins,
 * so every icon has the same weight as Switzer text at 15 px.
 * Decorative by default (aria-hidden). Pass `label` when an icon stands alone.
 */
import type { SVGProps } from "react";

export type IconProps = Omit<SVGProps<SVGSVGElement>, "children"> & {
  size?: number;
  label?: string;
};

function make(name: string, paths: React.ReactNode) {
  function Icon({ size = 16, label, strokeWidth = 1.6, ...rest }: IconProps) {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 20 20"
        fill="none"
        stroke="currentColor"
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden={label ? undefined : true}
        role={label ? "img" : undefined}
        aria-label={label}
        focusable="false"
        {...rest}
      >
        {paths}
      </svg>
    );
  }
  Icon.displayName = name;
  return Icon;
}

/* Health ------------------------------------------------------------- */
export const IconOnTrack = make(
  "IconOnTrack",
  <>
    <circle cx="10" cy="10" r="7.25" />
    <path d="M6.9 10.2l2.2 2.2 4-4.4" />
  </>,
);
export const IconAtRisk = make(
  "IconAtRisk",
  <>
    <path d="M10 3.2l7.1 12.4H2.9L10 3.2z" />
    <path d="M10 8v3.6" />
    <circle cx="10" cy="13.8" r="0.35" fill="currentColor" />
  </>,
);
export const IconOffTrack = make(
  "IconOffTrack",
  <>
    <path d="M7 2.9h6l4.1 4.1v6L13 17.1H7L2.9 13V7L7 2.9z" />
    <path d="M7.6 7.6l4.8 4.8M12.4 7.6l-4.8 4.8" />
  </>,
);
export const IconStale = make(
  "IconStale",
  <>
    <path d="M5.2 2.8h9.6M5.2 17.2h9.6" />
    <path d="M6.2 2.8c0 3.6 3.8 4.4 3.8 7.2s-3.8 3.6-3.8 7.2M13.8 2.8c0 3.6-3.8 4.4-3.8 7.2s3.8 3.6 3.8 7.2" />
    <path d="M7.8 15.6h4.4" />
  </>,
);
export const IconNoData = make(
  "IconNoData",
  <>
    <circle cx="10" cy="10" r="7.25" strokeDasharray="2.2 2.6" />
    <path d="M7.2 10h5.6" />
  </>,
);

/* General ------------------------------------------------------------ */
export const IconCheck = make("IconCheck", <path d="M4.5 10.4l3.6 3.6 7.4-8" />);
export const IconClose = make("IconClose", <path d="M5.2 5.2l9.6 9.6M14.8 5.2l-9.6 9.6" />);
export const IconPlus = make("IconPlus", <path d="M10 4.2v11.6M4.2 10h11.6" />);
export const IconMinus = make("IconMinus", <path d="M4.2 10h11.6" />);
export const IconChevronDown = make("IconChevronDown", <path d="M5.5 8l4.5 4.5L14.5 8" />);
export const IconChevronUp = make("IconChevronUp", <path d="M5.5 12L10 7.5l4.5 4.5" />);
export const IconChevronRight = make("IconChevronRight", <path d="M8 5.5l4.5 4.5L8 14.5" />);
export const IconChevronLeft = make("IconChevronLeft", <path d="M12 5.5L7.5 10l4.5 4.5" />);
export const IconSearch = make(
  "IconSearch",
  <>
    <circle cx="8.8" cy="8.8" r="5.3" />
    <path d="M12.8 12.8l3.6 3.6" />
  </>,
);
export const IconQuestion = make(
  "IconQuestion",
  <>
    <circle cx="10" cy="10" r="7.25" />
    <path d="M8 8.1a2.1 2.1 0 1 1 3 1.9c-.7.3-1 .8-1 1.5v.3" />
    <circle cx="10" cy="14.1" r="0.35" fill="currentColor" />
  </>,
);
export const IconInfo = make(
  "IconInfo",
  <>
    <circle cx="10" cy="10" r="7.25" />
    <path d="M10 9.2v4.6" />
    <circle cx="10" cy="6.4" r="0.35" fill="currentColor" />
  </>,
);
export const IconCalendar = make(
  "IconCalendar",
  <>
    <rect x="3.2" y="4.6" width="13.6" height="12" rx="1.6" />
    <path d="M3.2 8.4h13.6M7 3v3M13 3v3" />
  </>,
);
export const IconClock = make(
  "IconClock",
  <>
    <circle cx="10" cy="10" r="7.25" />
    <path d="M10 5.8V10l2.8 1.8" />
  </>,
);
export const IconPencil = make(
  "IconPencil",
  <>
    <path d="M12.6 4.2l3.2 3.2-8.6 8.6-3.9.7.7-3.9 8.6-8.6z" />
    <path d="M11.2 5.6l3.2 3.2" />
  </>,
);
export const IconTrash = make(
  "IconTrash",
  <>
    <path d="M4 6h12M8 6V4.2h4V6" />
    <path d="M5.4 6l.8 10h7.6l.8-10" />
  </>,
);
export const IconUndo = make(
  "IconUndo",
  <>
    <path d="M7.4 5L4 8.4l3.4 3.4" />
    <path d="M4 8.4h7.6a4.2 4.2 0 0 1 0 8.4H8" />
  </>,
);
export const IconMore = make(
  "IconMore",
  <>
    <circle cx="5" cy="10" r="0.6" fill="currentColor" />
    <circle cx="10" cy="10" r="0.6" fill="currentColor" />
    <circle cx="15" cy="10" r="0.6" fill="currentColor" />
  </>,
);
export const IconFilter = make("IconFilter", <path d="M3.5 5h13M6 10h8M8.5 15h3" />);
export const IconSort = make(
  "IconSort",
  <>
    <path d="M6.5 4v12M3.8 13.3l2.7 2.7 2.7-2.7" />
    <path d="M11.5 5.5h5M11.5 10h3.5M11.5 14.5h2" />
  </>,
);
export const IconShare = make(
  "IconShare",
  <>
    <path d="M11.2 3.4h5.4v5.4M16.6 3.4l-7.4 7.4" />
    <path d="M14.4 11.6v3.6c0 .8-.6 1.4-1.4 1.4H4.8c-.8 0-1.4-.6-1.4-1.4V7c0-.8.6-1.4 1.4-1.4h3.6" />
  </>,
);
export const IconLink = make(
  "IconLink",
  <>
    <path d="M8.6 11.4a3 3 0 0 0 4.2 0l2.6-2.6a3 3 0 0 0-4.2-4.2l-.9.9" />
    <path d="M11.4 8.6a3 3 0 0 0-4.2 0l-2.6 2.6a3 3 0 0 0 4.2 4.2l.9-.9" />
  </>,
);
export const IconCopy = make(
  "IconCopy",
  <>
    <rect x="7" y="7" width="9.4" height="9.4" rx="1.4" />
    <path d="M13 4.6V4.4c0-.8-.6-1.4-1.4-1.4H4.4C3.6 3 3 3.6 3 4.4v7.2c0 .8.6 1.4 1.4 1.4h.2" />
  </>,
);
export const IconLock = make(
  "IconLock",
  <>
    <rect x="4.2" y="8.8" width="11.6" height="8" rx="1.4" />
    <path d="M6.8 8.8V6.6a3.2 3.2 0 0 1 6.4 0v2.2" />
  </>,
);
export const IconEye = make(
  "IconEye",
  <>
    <path d="M2.4 10s2.8-5.2 7.6-5.2 7.6 5.2 7.6 5.2-2.8 5.2-7.6 5.2S2.4 10 2.4 10z" />
    <circle cx="10" cy="10" r="2.2" />
  </>,
);
export const IconEyeOff = make(
  "IconEyeOff",
  <>
    <path d="M8.2 5a7.4 7.4 0 0 1 1.8-.2c4.8 0 7.6 5.2 7.6 5.2a13 13 0 0 1-1.9 2.5M5.2 6.2A12.6 12.6 0 0 0 2.4 10s2.8 5.2 7.6 5.2a7.3 7.3 0 0 0 3.8-1" />
    <path d="M3.4 3.4l13.2 13.2" />
  </>,
);
export const IconFlag = make(
  "IconFlag",
  <>
    <path d="M5 17V3.6" />
    <path d="M5 4h9.4l-2 3.2 2 3.2H5" />
  </>,
);
export const IconBlocked = make(
  "IconBlocked",
  <>
    <circle cx="10" cy="10" r="7.25" />
    <path d="M5 15L15 5" />
  </>,
);
export const IconUser = make(
  "IconUser",
  <>
    <circle cx="10" cy="7" r="3.2" />
    <path d="M3.8 16.8c.8-3 3.3-4.8 6.2-4.8s5.4 1.8 6.2 4.8" />
  </>,
);
export const IconUsers = make(
  "IconUsers",
  <>
    <circle cx="7.6" cy="7.4" r="2.8" />
    <path d="M2.6 16.4c.6-2.6 2.6-4.2 5-4.2s4.4 1.6 5 4.2" />
    <path d="M12.6 4.8a2.8 2.8 0 0 1 0 5.2M14.4 12.4c1.4.5 2.5 1.8 3 4" />
  </>,
);
export const IconSun = make(
  "IconSun",
  <>
    <circle cx="10" cy="10" r="3.2" />
    <path d="M10 2.6v1.6M10 15.8v1.6M2.6 10h1.6M15.8 10h1.6M4.8 4.8l1.1 1.1M14.1 14.1l1.1 1.1M4.8 15.2l1.1-1.1M14.1 5.9l1.1-1.1" />
  </>,
);
export const IconMoon = make(
  "IconMoon",
  <path d="M15.8 12.4A6.6 6.6 0 0 1 7.6 4.2a6.6 6.6 0 1 0 8.2 8.2z" />,
);
export const IconMonitor = make(
  "IconMonitor",
  <>
    <rect x="2.8" y="3.8" width="14.4" height="9.6" rx="1.4" />
    <path d="M7.4 16.6h5.2M10 13.4v3.2" />
  </>,
);
export const IconCommand = make(
  "IconCommand",
  <path d="M7.2 7.2h5.6v5.6H7.2zM7.2 7.2V5.6a1.6 1.6 0 1 0-1.6 1.6h1.6zM12.8 7.2V5.6a1.6 1.6 0 1 1 1.6 1.6h-1.6zM7.2 12.8v1.6a1.6 1.6 0 1 1-1.6-1.6h1.6zM12.8 12.8v1.6a1.6 1.6 0 1 0 1.6-1.6h-1.6z" />,
);
export const IconRefresh = make(
  "IconRefresh",
  <>
    <path d="M15.6 8.4A5.8 5.8 0 0 0 5 6.2L3.8 7.6" />
    <path d="M3.8 4v3.6h3.6" />
    <path d="M4.4 11.6A5.8 5.8 0 0 0 15 13.8l1.2-1.4" />
    <path d="M16.2 16v-3.6h-3.6" />
  </>,
);
export const IconOffline = make(
  "IconOffline",
  <>
    <path d="M6 15.2H5a3.2 3.2 0 0 1-.4-6.4 4.8 4.8 0 0 1 8.4-2.2M15.6 9.6a3 3 0 0 1-.6 5.6H9.4" />
    <path d="M3.4 3.4l13.2 13.2" />
  </>,
);
export const IconDocument = make(
  "IconDocument",
  <>
    <path d="M5 2.8h6.4L15 6.4v10.8H5z" />
    <path d="M11.2 2.8v3.8H15M7.6 10.2h4.8M7.6 13.2h4.8" />
  </>,
);
export const IconUpload = make(
  "IconUpload",
  <>
    <path d="M10 13V3.6M6.6 7L10 3.6 13.4 7" />
    <path d="M3.6 13.4v2.2c0 .6.4 1 1 1h10.8c.6 0 1-.4 1-1v-2.2" />
  </>,
);
export const IconProjects = make(
  "IconProjects",
  <>
    <circle cx="6" cy="6" r="3.2" />
    <circle cx="14" cy="6" r="3.2" />
    <circle cx="6" cy="14" r="3.2" />
    <circle cx="14" cy="14" r="3.2" />
    <path d="M6 2.8A3.2 3.2 0 0 1 9.2 6" strokeWidth="2.4" />
  </>,
);
export const IconScore = make(
  "IconScore",
  <>
    <path d="M3.2 14.2a7 7 0 1 1 13.6 0" />
    <path d="M10 11.6l3-3.6" />
    <circle cx="10" cy="12" r="0.9" fill="currentColor" stroke="none" />
  </>,
);
export const IconActivity = make("IconActivity", <path d="M2.6 10.4h3.2l2-4.6 3.4 8.6 2-4h4.2" />);
export const IconSliders = make(
  "IconSliders",
  <>
    <path d="M3.4 6h7.4M14.6 6h2M3.4 14h2M9.2 14h7.4" />
    <circle cx="12.7" cy="6" r="1.9" />
    <circle cx="7.3" cy="14" r="1.9" />
  </>,
);
export const IconCheckIn = make(
  "IconCheckIn",
  <>
    <rect x="4.2" y="3.6" width="11.6" height="13.6" rx="1.4" />
    <path d="M7.6 2.6h4.8v2.2H7.6z" />
    <path d="M7.2 11l2 2 3.6-4" />
  </>,
);
export const IconWarning = IconAtRisk;

/* Media ---------------------------------------------------------------- */
export const IconPause = make(
  "IconPause",
  <>
    <path d="M7.5 5v10" />
    <path d="M12.5 5v10" />
  </>,
);

export const IconPlay = make("IconPlay", <path d="M7 4.8v10.4L15.2 10z" />);
