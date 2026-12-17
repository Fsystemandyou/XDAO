/** The mark: one blade turned four times around a diamond. Drawn from the owner's logo; the colour is the text's. */
export function Mark({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="-82 -82 164 164" fill="currentColor" aria-hidden="true">
      <path
        fillRule="evenodd"
        d="M-81-81H0L41-30 81-81V0L30 41 81 81H0L-41 30-81 81V0L-30-41ZM0-21 21 0 0 21-21 0Z"
      />
    </svg>
  );
}

/** "X DAO" in the letters of the logo. */
export function Wordmark({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="28 48 1476 240" fill="currentColor" role="img" aria-label="X DAO">
      <path d="M31 48H104L180 127 255 48H323L215 163 331 288H260L178 203 97 288H28L143 165Z" />
      <path fillRule="evenodd" d="M501 48H690Q784 48 784 140V196Q784 288 690 288H501ZM557 94V244H680Q729 244 729 196V142Q729 94 680 94Z" />
      <path d="M962 48H1036L1155 288H1095L998 95 903 288H843Z" />
      <path
        fillRule="evenodd"
        d="M1297 48H1419Q1504 48 1504 133V203Q1504 288 1419 288H1297Q1212 288 1212 203V133Q1212 48 1297 48ZM1308 94Q1266 94 1266 136V202Q1266 244 1308 244H1407Q1449 244 1449 202V136Q1449 94 1407 94Z"
      />
    </svg>
  );
}

/** Something is on its way: the mark turns while it is. */
export function Loading({ text }: { text: string }) {
  return (
    <p className="loading" role="status">
      <Mark className="loading-mark" />
      {text}
    </p>
  );
}
