import { useEffect, useState } from "react";

/** A persona runbook's folder and whether the home's runbook list admits it. */
export type PersonaFolder = { path: string; admitted: boolean };

/**
 * The folders of the persona runbooks the home's persona writer proved its own,
 * read again whenever the runbooks change. Unknown until the first answer and
 * after one that failed, so no row is offered for sharing on a guess.
 */
export function useReviewPersonaFolders(): PersonaFolder[] | undefined {
  const [ids, setIds] = useState<PersonaFolder[] | undefined>();
  useEffect(() => {
    let stopped = false;
    let newest = 0;
    // An answer to an older read is dropped, so a slow one never undoes what a newer one showed.
    const read = () => {
      const mine = ++newest;
      return window.infinitary.settings.reviewPersonas().then(
        (all) => {
          if (!stopped && mine === newest)
            setIds(all.map(({ path, admitted }) => ({ path, admitted })));
        },
        () => {
          if (!stopped && mine === newest) setIds(undefined);
        },
      );
    };
    void read();
    const off = window.infinitary.events.on((event) => {
      if (event.type === "runbooks_changed") void read();
    });
    return () => {
      stopped = true;
      off();
    };
  }, []);
  return ids;
}
