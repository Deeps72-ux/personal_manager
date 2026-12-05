const props = {
  width: 22,
  height: 22,
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 2,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
  "aria-hidden": true,
};

export const ListIcon = () => (
  <svg {...props}>
    <path d="M9 6h11M9 12h11M9 18h11" />
    <circle cx="4.5" cy="6" r="1" />
    <circle cx="4.5" cy="12" r="1" />
    <circle cx="4.5" cy="18" r="1" />
  </svg>
);

export const StackIcon = () => (
  <svg {...props}>
    <rect x="3" y="4" width="18" height="5" rx="1.5" />
    <rect x="5" y="11" width="14" height="4" rx="1.5" />
    <rect x="7" y="17" width="10" height="3" rx="1.5" />
  </svg>
);

/** A funnel-like pipeline: tasks go in at the top, the oldest comes out at the bottom. */
export const QueueIcon = () => (
  <svg {...props}>
    <path d="M4 4h16l-5 7v5l-6 4v-9z" />
  </svg>
);

export const CalendarIcon = () => (
  <svg {...props}>
    <rect x="3" y="5" width="18" height="16" rx="2" />
    <path d="M3 10h18M8 3v4M16 3v4" />
  </svg>
);

export const GripIcon = () => (
  <svg {...props} width={18} height={18}>
    <circle cx="9" cy="6" r="1" />
    <circle cx="15" cy="6" r="1" />
    <circle cx="9" cy="12" r="1" />
    <circle cx="15" cy="12" r="1" />
    <circle cx="9" cy="18" r="1" />
    <circle cx="15" cy="18" r="1" />
  </svg>
);

export const XIcon = () => (
  <svg {...props} width={18} height={18}>
    <path d="M6 6l12 12M18 6L6 18" />
  </svg>
);

export const ChevronLeft = () => (
  <svg {...props}>
    <path d="M15 18l-6-6 6-6" />
  </svg>
);

export const ChevronRight = () => (
  <svg {...props}>
    <path d="M9 18l6-6-6-6" />
  </svg>
);

export const TimerIcon = () => (
  <svg {...props}>
    <circle cx="12" cy="13" r="8" />
    <path d="M12 9v4l2.5 2.5M9.5 2h5" />
  </svg>
);

export const CheckIcon = () => (
  <svg {...props}>
    <path d="M5 12.5l4.5 4.5L19 7.5" />
  </svg>
);

export const ChartIcon = () => (
  <svg {...props}>
    <path d="M4 4v16h16" />
    <path d="M7 15l4-4 3 3 5-6" />
  </svg>
);

export const FolderIcon = () => (
  <svg {...props}>
    <path d="M3 7a2 2 0 0 1 2-2h4l2 2.5h8a2 2 0 0 1 2 2V18a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
  </svg>
);

export const FolderPlusIcon = () => (
  <svg {...props} width={18} height={18}>
    <path d="M3 7a2 2 0 0 1 2-2h4l2 2.5h8a2 2 0 0 1 2 2V18a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
    <path d="M12 11v6M9 14h6" />
  </svg>
);

/** "Move to…": an arrow going into a folder. */
export const MoveIcon = () => (
  <svg {...props} width={18} height={18}>
    <path d="M3 7a2 2 0 0 1 2-2h4l2 2.5h8a2 2 0 0 1 2 2V18a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
    <path d="M9 14h6M12.5 11.5L15 14l-2.5 2.5" />
  </svg>
);

export const CopyIcon = () => (
  <svg {...props} width={18} height={18}>
    <rect x="9" y="9" width="11" height="11" rx="2" />
    <path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1" />
  </svg>
);

export const PencilIcon = () => (
  <svg {...props} width={18} height={18}>
    <path d="M4 20h4L19 9l-4-4L4 16z" />
    <path d="M13.5 6.5l4 4" />
  </svg>
);

/** "Add to list now": a list with a plus. */
export const ListPlusIcon = () => (
  <svg {...props}>
    <path d="M4 6h11M4 12h11M4 18h7" />
    <path d="M18 15v6M15 18h6" />
  </svg>
);

/** Schedule the list shown for a later time: a calendar with a clock hand. */
export const ScheduleIcon = () => (
  <svg {...props}>
    <rect x="3" y="5" width="18" height="16" rx="2" />
    <path d="M3 10h18M8 3v4M16 3v4" />
    <path d="M12 13v3l2 1.5" />
  </svg>
);

/** A task's flowchart: a box, a decision diamond, a box. */
export const FlowIcon = () => (
  <svg {...props}>
    <rect x="8" y="2" width="8" height="5" rx="1" />
    <path d="M12 7v2.5M12 9.5l4 3-4 3-4-3z" />
    <path d="M12 15.5V17" />
    <rect x="8" y="17" width="8" height="5" rx="1" />
  </svg>
);

export const UndoIcon = () => (
  <svg {...props}>
    <path d="M9 14 4 9l5-5" />
    <path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" />
  </svg>
);

export const RedoIcon = () => (
  <svg {...props}>
    <path d="m15 14 5-5-5-5" />
    <path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13" />
  </svg>
);

export const ArrowUpIcon = () => (
  <svg {...props}>
    <path d="M12 19V5M5 12l7-7 7 7" />
  </svg>
);

export const ArrowDownIcon = () => (
  <svg {...props}>
    <path d="M12 5v14M5 12l7 7 7-7" />
  </svg>
);

export const MoreIcon = () => (
  <svg {...props}>
    <circle cx="5" cy="12" r="1" />
    <circle cx="12" cy="12" r="1" />
    <circle cx="19" cy="12" r="1" />
  </svg>
);
export const CameraIcon = () => (
  <svg {...props}>
    <path d="M4 8h3l1.5-2.5h7L17 8h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z" />
    <circle cx="12" cy="13" r="3.5" />
  </svg>
);
export const ImageIcon = () => (
  <svg {...props}>
    <rect x="3" y="4" width="18" height="16" rx="2" />
    <circle cx="9" cy="10" r="1.6" />
    <path d="M21 16l-5-5-9 9" />
  </svg>
);
