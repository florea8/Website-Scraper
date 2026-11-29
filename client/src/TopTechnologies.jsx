import { useMemo } from "react";

const LIMIT = 10;

// most common technologies first, ties in alphabetical order
function countTechnologies(results) {
  const counts = new Map();
  for (const { name } of results.flatMap((r) => r.technologies)) {
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return [...counts].sort(([nameA, a], [nameB, b]) => b - a || nameA.localeCompare(nameB));
}

export default function TopTechnologies({ results }) {
  const { scanned, counts } = useMemo(() => {
    const done = results.filter(Boolean);
    return { scanned: done.length, counts: countTechnologies(done) };
  }, [results]);

  if (!counts.length) return null;

  return (
    <section className="top-techs">
      <h2>Most used technologies</h2>
      <p className="top-techs-note">
        Share of the {scanned} scanned domains
        {counts.length > LIMIT && `, top ${LIMIT} of ${counts.length} technologies`}
      </p>
      <ol>
        {counts.slice(0, LIMIT).map(([name, count]) => {
          const share = Math.round((count / scanned) * 100);
          return (
            <li key={name} title={`${name}: ${count} of ${scanned} domains`}>
              <span className="top-techs-name">{name}</span>
              <span className="top-techs-track">
                <span className="top-techs-bar" style={{ width: `${(count / scanned) * 100}%` }} />
              </span>
              <span className="top-techs-value">
                {count} ({share}%)
              </span>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
