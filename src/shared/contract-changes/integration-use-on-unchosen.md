Adds the optional `useOnUnchosen` field to a row of the integrations view: the connection was just added and serves no project until its Use on is chosen, All projects or some projects.
A newer home omits it for views that do not list this change, so such a view reads the row as before and offers its Use on as it did.
A newer view with an older home gets no `useOnUnchosen` and reads each row as it was.
The iPhone and Android apps do not list this change, so their home omits the field and they read each row as before.
