/**
 * The four card schemes a card terminal takes, drawn small for the Card payment button (TengSern, 22 Dec 2026: a white tile with the
 * four card logos and no provider's name). These are simple drawings that stand in for the schemes' own artwork.
 */
export function CardMarks({ height = 26 }: { height?: number }) {
  return (
    <svg className="cardmarks" role="img" aria-label="Card" viewBox="0 0 236 44" height={height} style={{ display: "block" }}>
      {/* American Express */}
      <rect x="0" y="2" width="40" height="40" fill="#016fd0" />
      <text x="20" y="20" textAnchor="middle" fontFamily="Arial, Helvetica, sans-serif" fontWeight="900" fontSize="13" fill="#fff">AM</text>
      <text x="20" y="34" textAnchor="middle" fontFamily="Arial, Helvetica, sans-serif" fontWeight="900" fontSize="13" fill="#fff">EX</text>
      {/* UnionPay */}
      <g transform="translate(58 6)">
        <path d="M8 0h14l-6 32H2z" fill="#e21836" />
        <path d="M22 0h14l-6 32H16z" fill="#00447c" />
        <path d="M36 0h12a3 3 0 0 1 3 3.6L46 32H30z" fill="#007b84" />
        <text x="26" y="20" textAnchor="middle" fontFamily="Arial, Helvetica, sans-serif" fontWeight="700" fontStyle="italic" fontSize="9" fill="#fff">UnionPay</text>
      </g>
      {/* Visa */}
      <circle cx="146" cy="22" r="20" fill="#1434cb" />
      <text x="146" y="27" textAnchor="middle" fontFamily="Arial, Helvetica, sans-serif" fontWeight="900" fontStyle="italic" fontSize="13" fill="#fff">VISA</text>
      {/* Mastercard */}
      <circle cx="198" cy="22" r="16" fill="#eb001b" />
      <circle cx="218" cy="22" r="16" fill="#f79e1b" />
      <path d="M208 9.5a16 16 0 0 1 0 25 16 16 0 0 1 0-25z" fill="#ff5f00" />
    </svg>
  );
}
