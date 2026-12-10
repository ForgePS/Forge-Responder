/** A 1–5 rating as buttons (press again to clear). */
export default function RatingChips({ value, onChange, disabled = false, label = "Rating", low = "Poor", high = "Great", className = "engagement-chip" }) {
  return (
    <div>
      <div className="engagement-chips" role="group" aria-label={label}>
        {[1, 2, 3, 4, 5].map((n) => (
          <button key={n} type="button" className={className} aria-pressed={value === n} disabled={disabled}
            onClick={() => onChange(value === n ? null : n)}>
            {n}
          </button>
        ))}
      </div>
      <small className="occupancy-muted">1 = {low}, 5 = {high}</small>
    </div>
  );
}
