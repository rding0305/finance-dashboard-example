// Prints the README "Last updated" stamp in Eastern time, e.g. "2026-11-23 01:21 AM EST".
// Used instead of `TZ=... date` because Git Bash on Windows ignores TZ names.
const parts = Object.fromEntries(
  new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
    timeZoneName: 'short',
  })
    .formatToParts(new Date())
    .map((p) => [p.type, p.value]),
);

process.stdout.write(
  `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute} ${parts.dayPeriod} ${parts.timeZoneName}\n`,
);
