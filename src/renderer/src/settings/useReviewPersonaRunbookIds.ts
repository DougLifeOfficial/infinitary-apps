import { useEffect, useState } from "react";

/**
 * The ids of the personal runbooks the home's persona writer proved its own,
 * read again whenever the runbooks change. A home from before personas, or one
 * out of reach, answers nothing and no row is marked.
 */
export function useReviewPersonaRunbookIds(): string[] {
  const [ids, setIds] = useState<string[]>([]);
  useEffect(() => {
    let stopped = false;
    const read = () =>
      window.infinitary.settings.reviewPersonas().then(
        (all) => {
          if (!stopped) setIds(all.map((entry) => entry.runbookId));
        },
        () => {},
      );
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
