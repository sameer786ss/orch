import {
  siDiscord,
  siDocker,
  siGithub,
  siGoogle,
  siGooglecalendar,
  siGooglechrome,
  siGmail,
  siJira,
  siLinear,
  siNotion,
  siSentry,
  siStripe,
  siSupabase,
  siVercel,
  type SimpleIcon,
} from "simple-icons";

interface LogoProps {
  className?: string;
}

function SimpleBrandSvg({
  icon,
  color,
  className,
}: {
  icon: SimpleIcon;
  color?: string;
  className?: string;
}) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill={color ?? `#${icon.hex}`}
      className={className ? `brand-svg ${className}` : "brand-svg"}
      aria-hidden="true"
    >
      <path d={icon.path} />
    </svg>
  );
}

/** Official-style macOS Finder dual-tone icon for Workspace Files / Command Palette */
export function FinderLogo({ className }: LogoProps) {
  return (
    <svg
      viewBox="0 0 24 24"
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

/** Clean desktop workstation monitor icon for local machine workspaces */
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

/** Official 4-color Google Chrome SVG */
export function ChromeLogo({ className }: LogoProps) {
  return (
    <svg
      viewBox="0 0 24 24"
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

/** Official 4-color Google "G" SVG */
export function GoogleLogo({ className }: LogoProps) {
  return (
    <svg
      viewBox="0 0 24 24"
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

/** Official 4-color Slack octothorpe SVG */
export function SlackLogo({ className }: LogoProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      className={className ? `brand-svg ${className}` : "brand-svg"}
      aria-hidden="true"
    >
      <path d="M6.2 15.1a2.1 2.1 0 1 1-2.1-2.1h2.1v2.1Zm1.05 0a2.1 2.1 0 1 1 4.2 0v5.25a2.1 2.1 0 1 1-4.2 0V15.1Z" fill="#E01E5A" />
      <path d="M9.35 6.2a2.1 2.1 0 1 1 2.1-2.1v2.1h-2.1Zm0 1.05a2.1 2.1 0 1 1 0 4.2H4.1a2.1 2.1 0 1 1 0-4.2h5.25Z" fill="#36C5F0" />
      <path d="M18.25 9.35a2.1 2.1 0 1 1 2.1 2.1h-2.1v-2.1Zm-1.05 0a2.1 2.1 0 1 1-4.2 0V4.1a2.1 2.1 0 1 1 4.2 0v5.25Z" fill="#2EB67D" />
      <path d="M15.1 18.25a2.1 2.1 0 1 1-2.1 2.1v-2.1h2.1Zm0-1.05a2.1 2.1 0 1 1 0-4.2h5.25a2.1 2.1 0 1 1 0 4.2H15.1Z" fill="#ECB22E" />
    </svg>
  );
}

/** Official multi-color Google Drive SVG */
export function GoogleDriveLogo({ className }: LogoProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      className={className ? `brand-svg ${className}` : "brand-svg"}
      aria-hidden="true"
    >
      <path d="M8.5 3.5h7l6 10.4h-7l-6-10.4Z" fill="#FBBC04" />
      <path d="M2.5 13.9 6 20l6-10.4L8.5 3.5 2.5 13.9Z" fill="#34A853" />
      <path d="M6 20h12l3.5-6.1H9.5L6 20Z" fill="#4285F4" />
    </svg>
  );
}

/** Official multi-color Figma SVG */
export function FigmaLogo({ className }: LogoProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      className={className ? `brand-svg ${className}` : "brand-svg"}
      aria-hidden="true"
    >
      <path d="M9 21a3 3 0 0 0 3-3v-3H9a3 3 0 0 0 0 6Z" fill="#0ACF83" />
      <path d="M6 12a3 3 0 0 1 3-3h3v6H9a3 3 0 0 1-3-3Z" fill="#A259FF" />
      <path d="M6 6a3 3 0 0 1 3-3h3v6H9a3 3 0 0 1-3-3Z" fill="#F24E1E" />
      <path d="M12 3h3a3 3 0 0 1 0 6h-3V3Z" fill="#FF7262" />
      <path d="M18 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z" fill="#1ABCFE" />
    </svg>
  );
}

/** Official brand SVG resolver for connectors and web tools */
export function BrandConnectorLogo({ id, className }: { id: string; className?: string }) {
  const key = id.toLowerCase().replace(/[^a-z0-9]/g, "");

  switch (key) {
    case "github":
      return <SimpleBrandSvg icon={siGithub} color="#f5f5f7" className={className} />;
    case "linear":
      return <SimpleBrandSvg icon={siLinear} color="#6E7BF2" className={className} />;
    case "slack":
      return <SlackLogo className={className} />;
    case "googledrive":
    case "drive":
      return <GoogleDriveLogo className={className} />;
    case "gmail":
    case "googlemail":
      return <SimpleBrandSvg icon={siGmail} color="#EA4335" className={className} />;
    case "googlecalendar":
    case "calendar":
      return <SimpleBrandSvg icon={siGooglecalendar} color="#4285F4" className={className} />;
    case "jira":
      return <SimpleBrandSvg icon={siJira} color="#2684FF" className={className} />;
    case "figma":
      return <FigmaLogo className={className} />;
    case "notion":
      return <SimpleBrandSvg icon={siNotion} color="#f5f5f7" className={className} />;
    case "vercel":
      return <SimpleBrandSvg icon={siVercel} color="#f5f5f7" className={className} />;
    case "sentry":
      return <SimpleBrandSvg icon={siSentry} color="#8B72E8" className={className} />;
    case "supabase":
      return <SimpleBrandSvg icon={siSupabase} color="#3ECF8E" className={className} />;
    case "docker":
      return <SimpleBrandSvg icon={siDocker} color="#2496ED" className={className} />;
    case "discord":
      return <SimpleBrandSvg icon={siDiscord} color="#5865F2" className={className} />;
    case "stripe":
      return <SimpleBrandSvg icon={siStripe} color="#635BFF" className={className} />;
    case "chrome":
    case "googlechrome":
    case "browser":
    case "web":
      return <ChromeLogo className={className} />;
    case "google":
      return <GoogleLogo className={className} />;
    case "googlesearch":
      return <SimpleBrandSvg icon={siGoogle} color="#4285F4" className={className} />;
    case "chromeicon":
      return <SimpleBrandSvg icon={siGooglechrome} color="#4285F4" className={className} />;
    default:
      return null;
  }
}

export function hasOfficialBrandLogo(id: string): boolean {
  const key = id.toLowerCase().replace(/[^a-z0-9]/g, "");
  return [
    "github",
    "linear",
    "slack",
    "googledrive",
    "drive",
    "gmail",
    "googlemail",
    "googlecalendar",
    "calendar",
    "jira",
    "figma",
    "notion",
    "vercel",
    "sentry",
    "supabase",
    "docker",
    "discord",
    "stripe",
    "chrome",
    "googlechrome",
    "browser",
    "web",
    "google",
    "googlesearch",
  ].includes(key);
}
