interface BrandMarkProps {
  size?: number
  className?: string
}

export function BrandMark({ size = 36, className }: BrandMarkProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 512 512"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      <rect width="512" height="512" rx="40" fill="#161717" />
      <rect x="2" y="2" width="508" height="508" rx="39" stroke="rgba(255,255,255,0.09)" strokeWidth="4" />
      <path
        d="M222.213 255.967L222.27 256L222.25 256.032L222.289 256.099L222.174 256.164L141.962 395.099L90 365.099L152.969 256.032L90.0195 147L141.98 117L222.213 255.967Z"
        fill="#A7E823"
      />
      <path d="M386 406H326V316H256V256H326V106H386V406Z" fill="white" />
    </svg>
  )
}
