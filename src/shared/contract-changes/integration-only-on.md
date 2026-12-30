Adds the optional `onlyOn` and `canPin` fields to a row of the integrations view: the id of the one paired computer whose tasks alone may reach the connection (absent means tasks on any computer, as Use on allows).
Adds the optional `onlyOn` field to `inf:integrations:configure`'s patch, the computer id to pin to, or null to lift the pin.
A newer home sets `canPin` on every row that takes Use on, which tells a view the home can save a pin, and omits both fields for views that do not list this change, so such a view offers no pin and its rows read as before.
A newer view with an older home gets no `canPin`, so it shows no picker and never sends the patch field.
