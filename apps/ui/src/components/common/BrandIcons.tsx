import { useId } from "react";

interface LogoProps {
  className?: string;
}

export function FinderLogo({ className }: LogoProps) {
  const uid = useId();
  const g1 = `${uid}-g1`;
  const g2 = `${uid}-g2`;
  const g3 = `${uid}-g3`;
  const g4 = `${uid}-g4`;

  return (
    <svg
      viewBox="0 0 512 512"
      fill="none"
      className={className ? `brand-svg ${className}` : "brand-svg"}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={g1} x1="256.3" x2="256.3" y1="32" y2="131" gradientUnits="userSpaceOnUse">
          <stop offset=".46" stopColor="#e09f00" />
          <stop offset="1" stopColor="#bb8500" />
        </linearGradient>
        <linearGradient id={g2} x2="512" y1="284.1" y2="284.1" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#ffe28e" />
          <stop offset="1" stopColor="#ffcf48" />
        </linearGradient>
        <linearGradient id={g3} x1="51.6" x2="473.1" y1="83.4" y2="505" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#ffd65e" />
          <stop offset=".26" stopColor="#fed45a" />
          <stop offset=".46" stopColor="#fdd151" />
          <stop offset=".64" stopColor="#fccb40" />
          <stop offset=".81" stopColor="#f9c229" />
          <stop offset=".97" stopColor="#f6b70c" />
          <stop offset="1" stopColor="#f6b505" />
        </linearGradient>
        <linearGradient id={g4} x1="167.6" x2="332.6" y1="301.8" y2="537.4" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#1391dd" />
          <stop offset=".28" stopColor="#118cd8" />
          <stop offset=".6" stopColor="#0b7dcc" />
          <stop offset=".94" stopColor="#0166b7" />
          <stop offset="1" stopColor="#0062b4" />
        </linearGradient>
      </defs>
      <path
        fill={`url(#${g1})`}
        d="M.5 131V54.2C.5 42 10.4 32 22.7 32h133c12.3 0 25 9.5 51.7 47.6h278.9c14.2 0 25.7 8.8 25.7 23V131z"
      />
      <path
        fill={`url(#${g2})`}
        d="M0 135.8c0-13.2 10.7-23.9 23.9-23.9h138.3c15 0 46.3-22.8 45.9-23.1c-.3-.3 211.9-.1 281.8 0c12.2 0 22.1 9.9 22.1 22.1v345.8c0 12.7-10.3 22.9-22.9 22.9H23.4C10.5 479.6 0 469.1 0 456.2z"
      />
      <path
        fill={`url(#${g3})`}
        d="M0 145.6c0-14.2 11.5-25.7 25.7-25.7h136.4c15 0 46.3-22.8 45.9-23.1c-.3-.3 211.9-.1 281.8 0c12.2 0 22.1 9.9 22.1 22.1v337.8c0 12.7-10.3 22.9-22.9 22.9H23.4C10.5 479.6 0 469.1 0 456.2z"
      />
      <path
        fill={`url(#${g4})`}
        d="M146.4 335.6h218.8c32.2 0 58.3 26.1 58.3 58.3v86H88v-86c0-32.1 26.2-58.3 58.4-58.3"
      />
      <path
        fill="#114a8b"
        d="M350.4 409.9H159.8c-1.7 0-3-1.3-3-3s1.3-3 3-3h190.6c1.7 0 3 1.3 3 3s-1.3 3-3 3"
      />
    </svg>
  );
}

export function DesktopPcLogo({ className }: LogoProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      className={className ? `brand-svg ${className}` : "brand-svg"}
      aria-hidden="true"
    >
      <rect x="2.5" y="3.5" width="19" height="13" rx="2.5" stroke="currentColor" strokeWidth="1.7" />
      <rect x="4.75" y="5.75" width="14.5" height="8.5" rx="1" fill="currentColor" fillOpacity="0.16" />
      <path d="M9.5 16.5L8.5 20.5H15.5L14.5 16.5" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" />
      <path d="M7 20.5H17" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
    </svg>
  );
}

export function ChromeLogo({ className }: LogoProps) {
  return (
    <svg
      viewBox="-0.5 -0.5 25 25"
      fill="none"
      className={className ? `brand-svg ${className}` : "brand-svg"}
      aria-hidden="true"
    >
      <path d="M12 2a10 10 0 0 1 8.66 5H12a5 5 0 0 0-4.33 2.5L3.86 4.92A9.97 9.97 0 0 1 12 2Z" fill="#EA4335" />
      <path d="M3.86 4.92 7.67 9.5a5 5 0 0 0 4.33 7.5l-3.44 5.95A10 10 0 0 1 3.86 4.92Z" fill="#34A853" />
      <path d="M12 7h8.66A10 10 0 0 1 8.56 21.4L12 17a5 5 0 0 0 0-10Z" fill="#FBBC05" />
      <circle cx="12" cy="12" r="4.2" fill="#FFFFFF" />
      <circle cx="12" cy="12" r="3.3" fill="#4285F4" />
    </svg>
  );
}

export function GoogleLogo({ className }: LogoProps) {
  return (
    <svg
      viewBox="-0.5 -0.5 25 25"
      fill="none"
      className={className ? `brand-svg ${className}` : "brand-svg"}
      aria-hidden="true"
    >
      <path
        d="M21.8 12.23c0-.72-.06-1.41-.18-2.08H12v3.94h5.5a4.7 4.7 0 0 1-2.04 3.08v2.56h3.3c1.93-1.78 3.04-4.4 3.04-7.5Z"
        fill="#4285F4"
      />
      <path
        d="M12 22c2.76 0 5.07-.91 6.76-2.47l-3.3-2.56c-.91.61-2.08.98-3.46.98-2.66 0-4.91-1.8-5.72-4.21H2.87v2.64A10.2 10.2 0 0 0 12 22Z"
        fill="#34A853"
      />
      <path
        d="M6.28 13.74A6.12 6.12 0 0 1 5.96 12c0-.61.11-1.2.32-1.74V7.62H2.87A10.2 10.2 0 0 0 1.8 12c0 1.65.4 3.21 1.07 4.38l3.41-2.64Z"
        fill="#FBBC05"
      />
      <path
        d="M12 6.05c1.5 0 2.85.52 3.91 1.53l2.93-2.93C17.06 2.99 14.76 2 12 2a10.2 10.2 0 0 0-9.13 5.62l3.41 2.64C7.09 7.85 9.34 6.05 12 6.05Z"
        fill="#EA4335"
      />
    </svg>
  );
}
