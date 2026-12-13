interface LogoProps {
  className?: string;
}

export function FinderLogo({ className }: LogoProps) {
  return (
    <svg
      viewBox="-1 -1 26 26"
      fill="none"
      className={className ? `brand-svg ${className}` : "brand-svg"}
      aria-hidden="true"
    >
      <rect x="2" y="2" width="20" height="20" rx="5" fill="#1D9BF0" />
      <path
        d="M12.6 2H17a5 5 0 0 1 5 5v10a5 5 0 0 1-5 5h-4.6c-.8-3.1-.8-6.4 0-9.2h2.2c.2-3.4-.3-7.3-2-10.8Z"
        fill="#EAF4FF"
      />
      <rect x="7.5" y="7.8" width="1.7" height="3.1" rx="0.85" fill="#0B2540" />
      <rect x="14.9" y="7.8" width="1.7" height="3.1" rx="0.85" fill="#0B2540" />
      <path
        d="M7.2 14.9c1.5 1.8 3.2 2.4 4.8 2.4 1.7 0 3.4-.6 4.8-2.4"
        stroke="#0B2540"
        strokeWidth="1.6"
        strokeLinecap="round"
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
