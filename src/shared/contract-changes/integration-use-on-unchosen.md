Adds the optional `useOnUnchosen` field to a row of the integrations view: the connection was just added and serves no project until its Use on is chosen, All projects or some projects.
A newer home omits it, and `takesUseOn`, for that row in views that do not list this change, so such a view offers no Use on control for the row rather than reading it as All projects with a preselected default; the home keeps refusing work on it.
A newer view with an older home gets no `useOnUnchosen` and reads each row as it was.
The iPhone and Android apps do not list this change, so their home omits the field and `takesUseOn` for that row, and they show no Use on control for it.
