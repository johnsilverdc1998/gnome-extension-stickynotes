# Sticky Notes Panel

A single-column notes panel extension built with native GNOME Shell controls.

- Appears on the left side of the top panel, alongside menus such as
  Applications and Places.
- Follows the same panel-label, popup-row, hover-state, symbolic-icon, and
  circular action-button patterns as Fedora's built-in Applications and Places
  extensions.
- Uses the active Shell theme for hover, focus, and typography states.
- Each row contains an editable text field on the left and Copy and Delete
  buttons on the right. The complete editor box accepts the first click and
  focuses an existing note at the end; later clicks place the caret within its
  text. Clicking outside laid-out text returns the caret to the end.
- Note text is limited to 1,000 Unicode characters.
- Typing or pasting beyond the limit retains the first 1,000 characters and
  marks the editor with a red border. The border clears after a subsequent
  valid edit reduces the content below the limit.
- The editor starts at one line and grows to at most two lines. Overflowing
  unfocused notes retain their first and last visual lines, with `...` marking
  the hidden middle on both lines.
- A newly created note with no non-whitespace content is discarded instead of
  being saved or archived. Empty notes retained from an older release remain
  editable and are not mistaken for new drafts.
- GNOME Shell's IBus candidate popup is kept above the notes menu.
- Clipboard access only occurs after an explicit click on the Copy button.
- Delete moves a note into a persistent local archive instead of erasing it.
- Notes left active from the previous GNOME Shell process are archived when a
  new Shell process starts.
- Uses no third-party runtime, external process, or custom color scheme.

## Compatibility

The extension uses the ES module extension API introduced with GNOME 45 and
declares support for GNOME Shell 45 through 50.

GNOME does not publish a separately named long-term-support API for Shell
extensions. This project therefore treats the stable GNOME 45+ ES module API
as its compatibility baseline and avoids unnecessary private Shell APIs.

## Build and Install

Run the automated storage tests and package validation:

```sh
make check
```

Build the extension archive:

```sh
make pack
```

Install it for the current user:

```sh
make install
gnome-extensions enable stickynotes@johnsilver.local
```

A Wayland session will usually need to be logged out and back in before GNOME
Shell discovers a newly installed extension.

## Local Data

All note content is stored at:

```text
${XDG_DATA_HOME:-~/.local/share}/stickynotes@johnsilver.local/notes.json
```

The file contains versioned JSON with separate `active` and `archive`
collections. Writes use the asynchronous GIO atomic replacement API. The data
directory is created with mode `0700`, and new data files are created with
private permissions.

Archived records retain their creation, modification, and archival timestamps,
as well as the archival reason. The interface intentionally provides no archive
submenu, but archived content remains available in the local JSON file.

Automatic archival follows the lifetime of the GNOME Shell process. Locking and
unlocking the session, or disabling and enabling the extension within the same
process, is not treated as a restart. Logging out, restarting GNOME Shell, or
restarting the system causes the next extension enable to archive notes left
active by the previous Shell process.

## Interaction

Click **Notes** in the top panel to open the menu. Select **New note** to create
a row and focus its text field. Click anywhere in an existing editor once to
focus it at the end, then click its text to reposition the caret. A click in
unused editor space returns the caret to the end. Text changes are saved after
a 300 ms debounce;
closing the menu or disabling the extension flushes pending edits immediately.
Abandoning a blank new note removes it without adding it to the local archive.

The trash button is presented as Delete in the interface, but its implementation
only moves the note to the local `archive` collection.

## Official Design References

- [GNOME 45 ES module migration](https://gjs.guide/extensions/upgrading/gnome-shell-45.html)
- [GNOME Popup Menu API](https://gjs.guide/extensions/topics/popup-menu.html)
- [GNOME St widgets](https://gjs.guide/extensions/topics/st-widgets.html)
- [GJS/GIO file operations](https://gjs.guide/guides/gio/file-operations.html)
- [GNOME Shell extension review guidelines](https://gjs.guide/extensions/review-guidelines/review-guidelines.html)
