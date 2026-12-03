/**
 * The person switcher above every screen: [Alex] [Sam] [Combined]. A group of radio
 * buttons styled as one segmented control, so it works with a keyboard (arrow keys) and is read
 * as a single choice. The chosen segment is filled Cobalt, not only recolored.
 */
import { useId } from 'react';
import { VIEWS, viewName } from '../lib/people';
import { useView } from './viewContext';

export function ViewSwitch() {
  const { view, setView, people } = useView();
  const name = useId();
  if (!people) return null;
  return (
    <fieldset className="no-print">
      <legend className="sr-only">Whose money to show</legend>
      <div className="inline-flex rounded-full bg-hairline p-1">
        {VIEWS.map((v) => (
          <label
            key={v}
            className={[
              'flex min-h-11 cursor-pointer items-center rounded-full px-4 text-small',
              'has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-cobalt',
              v === view ? 'bg-cobalt font-semibold text-on-cobalt' : 'text-ink',
            ].join(' ')}
          >
            <input
              type="radio"
              name={name}
              value={v}
              className="sr-only"
              checked={v === view}
              onChange={() => {
                setView(v);
              }}
            />
            {viewName(v, people)}
          </label>
        ))}
      </div>
    </fieldset>
  );
}
