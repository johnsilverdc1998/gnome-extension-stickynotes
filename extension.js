// SPDX-License-Identifier: MIT

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {
    Extension,
    gettext as _,
} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as IBusManager from 'resource:///org/gnome/shell/misc/ibusManager.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {NoteStore} from './noteStore.js';
import {
    compactNoteText,
    hasNoteContent,
    limitNoteText,
} from './textUtils.js';

const SAVE_DELAY_MS = 300;

// Extension objects may be disabled and enabled again when the session mode
// changes. An ES module remains loaded for the lifetime of the Shell process,
// so this distinguishes a real Shell restart from an unlock or manual toggle.
let archivedThisShellProcess = false;

class NoteMenuItem extends PopupMenu.PopupBaseMenuItem {
    static {
        GObject.registerClass(this);
    }

    constructor(note, callbacks) {
        super({
            activate: false,
            can_focus: false,
            hover: false,
            reactive: true,
            style_class: 'sticky-note-menu-item',
        });

        this.noteId = note.id;
        this._callbacks = callbacks;
        this._text = limitNoteText(note.text);
        this._changingDisplay = false;
        this._editing = false;
        this._limitExceeded = false;

        this._entry = new St.Entry({
            clip_to_allocation: true,
            x_expand: true,
            can_focus: true,
            hint_text: _('Write a note…'),
            reactive: true,
            style_class: 'sticky-note-entry',
        });
        this._entry.clutter_text.set_activatable(false);
        this._entry.clutter_text.set_line_wrap(true);
        this._entry.clutter_text.set_line_wrap_mode(Pango.WrapMode.WORD_CHAR);
        this._entry.clutter_text.set_single_line_mode(false);
        this._setDisplayedText(compactNoteText(this._text));

        // Capture on the complete row, which remains pickable behind the
        // entry. St.Entry only allocates its Clutter.Text child to the natural
        // text height, so listening on the child alone misses entry padding.
        this.connect('captured-event', (_actor, event) => {
            return this._onRowCapturedEvent(event);
        });

        this._entry.clutter_text.connect('text-changed', () => {
            if (this._changingDisplay || !this._editing)
                return;

            const attemptedText = this._entry.get_text();
            const limitedText = limitNoteText(attemptedText);

            if (limitedText !== attemptedText) {
                const cursorPosition =
                    this._entry.clutter_text.get_cursor_position();
                this._text = limitedText;
                this._setLimitExceeded(true);
                this._setDisplayedText(limitedText);
                this._entry.clutter_text.set_cursor_position(
                    cursorPosition < 0
                        ? -1
                        : Math.min(cursorPosition, Array.from(limitedText).length)
                );
                this._callbacks.onTextChanged(this.noteId, this._text);
                return;
            }

            this._setLimitExceeded(false);
            this._text = limitedText;
            this._callbacks.onTextChanged(this.noteId, this._text);
        });
        this._entry.clutter_text.connect('key-focus-in', () => {
            this._startEditing();
        });
        this._entry.clutter_text.connect('key-focus-out', () => {
            this._stopEditing();
            this._callbacks.onEditingFinished(
                this.noteId,
                this._text,
                this
            );
        });
        this.add_child(this._entry);

        if (this._text !== note.text)
            this._callbacks.onTextChanged(this.noteId, this._text);

        const copyButton = this._createIconButton(
            'edit-copy-symbolic',
            _('Copy note')
        );
        copyButton.connect('clicked', () => {
            this._callbacks.onCopy(this._text);
        });
        this.add_child(copyButton);

        const deleteButton = this._createIconButton(
            'user-trash-symbolic',
            _('Delete note (archive locally)')
        );
        deleteButton.connect('clicked', () => {
            this._callbacks.onArchive(this.noteId);
        });
        this.add_child(deleteButton);
    }

    focusEntry() {
        this._startEditing();
        this._moveCursorToEnd();
        this._entry.clutter_text.grab_key_focus();
    }

    hasEntryFocus() {
        return this._entry.clutter_text.has_key_focus();
    }

    _onRowCapturedEvent(event) {
        if (event.type() !== Clutter.EventType.BUTTON_PRESS &&
            event.type() !== Clutter.EventType.TOUCH_BEGIN)
            return Clutter.EVENT_PROPAGATE;

        if (!this._eventInsideEntry(event))
            return Clutter.EVENT_PROPAGATE;

        // The first press only enters editing mode. This avoids applying a
        // pointer position to the compact representation that was visible
        // before focus; later presses can position the caret normally.
        if (!this.hasEntryFocus()) {
            this.focusEntry();
            return Clutter.EVENT_STOP;
        }

        // Pango reports whether a point actually hits laid-out text. Clutter's
        // default behavior clamps a press in empty space to the nearest line;
        // use the end of the complete note instead.
        if (!this._eventHitsText(event)) {
            this._moveCursorToEnd();
            return Clutter.EVENT_STOP;
        }

        return Clutter.EVENT_PROPAGATE;
    }

    _eventInsideEntry(event) {
        const [stageX, stageY] = event.get_coords();
        const [transformed, localX, localY] =
            this._entry.transform_stage_point(stageX, stageY);
        return transformed &&
            localX >= 0 && localX < this._entry.width &&
            localY >= 0 && localY < this._entry.height;
    }

    _eventHitsText(event) {
        const clutterText = this._entry.clutter_text;
        const [stageX, stageY] = event.get_coords();
        const [transformed, localX, localY] =
            clutterText.transform_stage_point(stageX, stageY);
        if (!transformed)
            return false;

        const [layoutX, layoutY] = clutterText.get_layout_offsets();
        const scale = clutterText.get_resource_scale();
        const [insideText] = clutterText.get_layout().xy_to_index(
            Math.ceil((localX - layoutX) * scale * Pango.SCALE),
            Math.ceil((localY - layoutY) * scale * Pango.SCALE)
        );
        return insideText;
    }

    _moveCursorToEnd() {
        this._entry.clutter_text.set_selection(-1, -1);
    }

    _startEditing() {
        if (this._editing)
            return;

        this._editing = true;
        this._setDisplayedText(this._text);
        this._callbacks.onEditingStarted(this.noteId);
    }

    _stopEditing() {
        if (!this._editing)
            return;

        this._editing = false;
        this._setDisplayedText(compactNoteText(this._text));
    }

    _setDisplayedText(text) {
        this._changingDisplay = true;
        this._entry.set_text(text);
        this._changingDisplay = false;
    }

    _setLimitExceeded(exceeded) {
        if (this._limitExceeded === exceeded)
            return;

        this._limitExceeded = exceeded;
        if (exceeded)
            this._entry.add_style_class_name('character-limit-error');
        else
            this._entry.remove_style_class_name('character-limit-error');
    }

    _createIconButton(iconName, accessibleName) {
        return new St.Button({
            accessible_name: accessibleName,
            can_focus: true,
            child: new St.Icon({
                icon_name: iconName,
                style_class: 'popup-menu-icon',
            }),
            style_class: 'button',
        });
    }
}

class StickyNotesIndicator extends PanelMenu.Button {
    static {
        GObject.registerClass(this);
    }

    constructor(store, reportError) {
        super(0.5, _('Notes'), false);

        this._store = store;
        this._reportError = reportError;
        this._saveSourceId = 0;
        this._focusSourceId = 0;
        this._pendingFocusId = null;
        this._draftNoteIds = new Set();
        this._draftCleanupSources = new Map();
        this._candidateRaiseSourceId = 0;
        this._ready = false;
        this._destroying = false;

        this._candidatePopup =
            IBusManager.getIBusManager()._candidatePopup ?? null;
        this._candidatePopup?.connectObject(
            'notify::visible', () => {
                if (this._candidatePopup.visible && this.menu.isOpen)
                    this._scheduleCandidatePopupRaise();
            },
            this
        );

        this._keepMenuBelowInputPopups();

        const label = new St.Label({
            text: _('Notes'),
            y_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this.add_child(label);

        this.menu.connect('open-state-changed', (_menu, isOpen) => {
            if (isOpen) {
                this._keepMenuBelowInputPopups();
                this._scheduleCandidatePopupRaise();
                return;
            }

            if (!isOpen && this._ready && !this._destroying &&
                !this._pendingFocusId) {
                this._finalizeDrafts();
                this._saveNow();
                this._renderNotes();
            }
        });

        this._showStatus(_('Loading notes…'));
    }

    setReady() {
        this._ready = true;
        this._renderNotes();
    }

    setError() {
        this._ready = false;
        this._showStatus(_('Notes could not be loaded'));
    }

    flush() {
        this._cancelPendingFocus();
        this._finalizeDrafts();
        this._saveNow();
        return this._store.flush();
    }

    _renderNotes(focusId = null) {
        this._cancelPendingFocus();
        this.menu.removeAll();

        const notes = this._store.notes;
        let focusItem = null;

        if (notes.length === 0) {
            const emptyItem = new PopupMenu.PopupMenuItem(
                _('No active notes'),
                {
                    can_focus: false,
                    reactive: false,
                }
            );
            this.menu.addMenuItem(emptyItem);
        } else {
            const section = new PopupMenu.PopupMenuSection();

            for (const note of notes) {
                const item = new NoteMenuItem(note, {
                    onTextChanged: (id, text) => {
                        if (this._store.updateNote(id, text))
                            this._scheduleSave();
                    },
                    onEditingStarted: id => {
                        this._cancelDraftCleanup(id);
                        this._scheduleCandidatePopupRaise();
                    },
                    onEditingFinished: (id, text, actor) =>
                        this._finishEditing(id, text, actor),
                    onCopy: text => this._copy(text),
                    onArchive: id => this._archive(id),
                });
                section.addMenuItem(item);

                if (note.id === focusId)
                    focusItem = item;
            }

            this.menu.addMenuItem(section);
        }

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        const addItem = new PopupMenu.PopupImageMenuItem(
            _('New note'),
            'list-add-symbolic'
        );
        addItem.connect('activate', () => this._createNote());
        this.menu.addMenuItem(addItem);

        if (focusItem) {
            this._pendingFocusId = focusId;
            this._focusSourceId = GLib.idle_add(
                GLib.PRIORITY_DEFAULT_IDLE,
                () => {
                    this._focusSourceId = 0;
                    if (this._pendingFocusId !== focusId)
                        return GLib.SOURCE_REMOVE;

                    this._pendingFocusId = null;
                    // PopupImageMenuItem activation closes its parent menu after
                    // our callback. Reopen it so a newly created note is
                    // immediately editable.
                    this.menu.open(false);
                    focusItem.focusEntry();
                    return GLib.SOURCE_REMOVE;
                }
            );
        }
    }

    _showStatus(text) {
        this.menu.removeAll();
        this.menu.addMenuItem(new PopupMenu.PopupMenuItem(text, {
            can_focus: false,
            reactive: false,
        }));
    }

    _createNote() {
        if (!this._ready)
            return;

        this._finalizeDrafts();
        this._saveNow();
        const note = this._store.createNote();
        this._draftNoteIds.add(note.id);
        this._renderNotes(note.id);
    }

    _copy(text) {
        St.Clipboard.get_default().set_text(
            St.ClipboardType.CLIPBOARD,
            text
        );
    }

    _archive(id) {
        this._cancelDraftCleanup(id);
        const wasDraft = this._draftNoteIds.delete(id);
        if (wasDraft && this._store.discardEmptyNote(id)) {
            this._saveNow();
            this._renderNotes();
            return;
        }

        if (!this._store.archiveNote(id))
            return;

        this._saveNow();
        this._renderNotes();
    }

    _finishEditing(id, text, actor) {
        if (!this._draftNoteIds.has(id))
            return;

        if (hasNoteContent(text)) {
            this._draftNoteIds.delete(id);
            return;
        }

        this._cancelDraftCleanup(id);
        const sourceId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._draftCleanupSources.delete(id);

            if (!this._draftNoteIds.has(id))
                return GLib.SOURCE_REMOVE;

            if (actor.hasEntryFocus())
                return GLib.SOURCE_REMOVE;

            const note = this._store.notes.find(candidate => candidate.id === id);
            if (note && hasNoteContent(note.text)) {
                this._draftNoteIds.delete(id);
                return GLib.SOURCE_REMOVE;
            }

            this._draftNoteIds.delete(id);
            if (this._store.discardEmptyNote(id)) {
                if (actor.get_parent())
                    actor.destroy();
                this._saveNow();
            }

            return GLib.SOURCE_REMOVE;
        });
        this._draftCleanupSources.set(id, sourceId);
    }

    _finalizeDrafts() {
        for (const id of [...this._draftNoteIds]) {
            this._cancelDraftCleanup(id);
            const note = this._store.notes.find(candidate => candidate.id === id);

            if (!note || this._store.discardEmptyNote(id))
                this._draftNoteIds.delete(id);
            else if (hasNoteContent(note.text))
                this._draftNoteIds.delete(id);
        }
    }

    _cancelDraftCleanup(id) {
        const sourceId = this._draftCleanupSources.get(id);
        if (!sourceId)
            return;

        GLib.Source.remove(sourceId);
        this._draftCleanupSources.delete(id);
    }

    _cancelPendingFocus() {
        if (this._focusSourceId) {
            GLib.Source.remove(this._focusSourceId);
            this._focusSourceId = 0;
        }

        this._pendingFocusId = null;
    }

    _scheduleSave() {
        if (this._saveSourceId)
            GLib.Source.remove(this._saveSourceId);

        this._saveSourceId = GLib.timeout_add(
            GLib.PRIORITY_DEFAULT,
            SAVE_DELAY_MS,
            () => {
                this._saveSourceId = 0;
                this._persist();
                return GLib.SOURCE_REMOVE;
            }
        );
    }

    _saveNow() {
        if (this._saveSourceId) {
            GLib.Source.remove(this._saveSourceId);
            this._saveSourceId = 0;
        }

        if (this._ready)
            this._persist();
    }

    _persist() {
        this._store.save({
            draftNoteIds: this._draftNoteIds,
        }).catch(this._reportError);
    }

    _keepMenuBelowInputPopups() {
        const {keyboardBox, uiGroup} = Main.layoutManager;
        if (keyboardBox?.get_parent() === uiGroup &&
            this.menu.actor.get_parent() === uiGroup) {
            uiGroup.set_child_below_sibling(this.menu.actor, keyboardBox);
        }
    }

    _scheduleCandidatePopupRaise() {
        if (this._destroying || !this.menu.isOpen)
            return;

        if (this._candidateRaiseSourceId)
            GLib.Source.remove(this._candidateRaiseSourceId);

        this._candidateRaiseSourceId = GLib.idle_add(
            GLib.PRIORITY_DEFAULT_IDLE,
            () => {
                this._candidateRaiseSourceId = 0;
                const popupParent = this._candidatePopup?.get_parent();
                if (!this._destroying && this.menu.isOpen &&
                    this._candidatePopup.visible && popupParent &&
                    popupParent === this.menu.actor.get_parent()) {
                    popupParent.set_child_above_sibling(
                        this._candidatePopup,
                        this.menu.actor
                    );
                }
                return GLib.SOURCE_REMOVE;
            }
        );
    }

    _onDestroy() {
        this._destroying = true;
        this._cancelPendingFocus();
        for (const id of [...this._draftCleanupSources.keys()])
            this._cancelDraftCleanup(id);

        if (this._saveSourceId) {
            GLib.Source.remove(this._saveSourceId);
            this._saveSourceId = 0;
        }

        if (this._candidateRaiseSourceId) {
            GLib.Source.remove(this._candidateRaiseSourceId);
            this._candidateRaiseSourceId = 0;
        }

        super._onDestroy();
    }
}

export default class StickyNotesExtension extends Extension {
    enable() {
        this._enableGeneration = (this._enableGeneration ?? 0) + 1;
        const generation = this._enableGeneration;
        const shouldArchiveOnLoad = !archivedThisShellProcess;
        archivedThisShellProcess = true;

        this._store = new NoteStore();
        this._indicator = new StickyNotesIndicator(
            this._store,
            error => this._logError(error)
        );

        let position = Main.sessionMode.panel.left.length;
        if ('apps-menu' in Main.panel.statusArea)
            position++;
        if ('places-menu' in Main.panel.statusArea)
            position++;

        Main.panel.addToStatusArea(
            this.uuid,
            this._indicator,
            position,
            'left'
        );

        const loadOperation = shouldArchiveOnLoad
            ? this._store.loadAndArchiveOnStartup()
            : this._store.load();

        loadOperation
            .then(() => {
                if (this._enableGeneration === generation)
                    this._indicator?.setReady();
            })
            .catch(error => {
                this._logError(error);
                if (this._enableGeneration === generation)
                    this._indicator?.setError();
            });
    }

    disable() {
        this._enableGeneration++;

        const indicator = this._indicator;
        if (indicator) {
            indicator.flush().catch(error => this._logError(error));
            indicator.destroy();
        }

        this._indicator = null;
        this._store = null;
    }

    _logError(error) {
        console.error(`[${this.uuid}]`, error);
    }
}
