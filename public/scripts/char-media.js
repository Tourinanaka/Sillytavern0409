/**
 * Handles inline media (reference images) for character cards.
 * These images are stored in character data extensions and can be
 * sent to VLMs as visual context alongside character descriptions.
 */

import {
    characters,
    this_chid,
    eventSource,
    event_types,
} from '../script.js';
import {
    getBase64Async,
    saveBase64AsFile,
    getStringHash,
    getFileExtension,
} from './utils.js';
import { writeExtensionField } from './extensions.js';
import { MEDIA_TYPE } from './constants.js';
import { t } from './i18n.js';
import { DragAndDropHandler } from './dragdrop.js';
import { renderTemplateAsync } from './templates.js';
import { POPUP_RESULT, POPUP_TYPE, callGenericPopup } from './popup.js';

/**
 * @typedef {object} CharacterMediaAttachment
 * @property {string} url - Server-relative URL of the uploaded image
 * @property {string} name - Original file name
 * @property {string} field - Character field this image is associated with
 * @property {number} created - Timestamp of when the image was attached
 */

const EXTENSION_KEY = 'inline_media';

/** @type {WeakMap<EventTarget, EventListener>} */
const pasteHandlers = new WeakMap();

/**
 * Gets the inline media array for the current character.
 * @returns {CharacterMediaAttachment[]}
 */
export function getCharacterInlineMedia() {
    const character = characters[this_chid];
    if (!character?.data?.extensions?.[EXTENSION_KEY]) {
        return [];
    }
    return character.data.extensions[EXTENSION_KEY];
}

/**
 * Gets inline media filtered by field name.
 * @param {string} field - The character card field name
 * @returns {CharacterMediaAttachment[]}
 */
export function getCharacterInlineMediaForField(field) {
    return getCharacterInlineMedia().filter(m => m.field === field);
}

/**
 * Uploads an image file and attaches it to a character card field.
 * @param {File} file - The image file to upload
 * @param {string} field - The character card field to associate with
 * @returns {Promise<CharacterMediaAttachment|null>} The created attachment, or null on failure
 */
export async function attachImageToCharacter(file, field) {
    if (this_chid === undefined) {
        toastr.warning(t`No character selected.`);
        return null;
    }

    const character = characters[this_chid];
    if (!character) {
        return null;
    }

    const mediaType = MEDIA_TYPE.getFromMime(file.type);
    if (mediaType !== MEDIA_TYPE.IMAGE) {
        toastr.warning(t`Only image files are supported for character reference images.`);
        return null;
    }

    try {
        const base64 = await getBase64Async(file);
        const base64Data = base64.split(',')[1];
        const extension = getFileExtension(file);
        const slug = getStringHash(file.name);
        const fileName = `char_ref_${Date.now()}_${slug}`;
        const charName = character.name || 'unknown';

        const imageUrl = await saveBase64AsFile(base64Data, charName, fileName, extension);

        /** @type {CharacterMediaAttachment} */
        const attachment = {
            url: imageUrl,
            name: file.name,
            field: field,
            created: Date.now(),
        };

        const media = getCharacterInlineMedia();
        media.push(attachment);
        await writeExtensionField(this_chid, EXTENSION_KEY, media);

        return attachment;
    } catch (error) {
        console.error('Failed to attach image to character', error);
        toastr.error(t`Failed to upload the image.`);
        return null;
    }
}

/**
 * Removes an inline media attachment from the character by index.
 * @param {number} index - Index in the inline_media array
 * @returns {Promise<void>}
 */
export async function removeCharacterInlineMedia(index) {
    const media = getCharacterInlineMedia();
    if (index < 0 || index >= media.length) {
        console.warn('Invalid media index', index);
        return;
    }

    media.splice(index, 1);
    await writeExtensionField(this_chid, EXTENSION_KEY, media);
}

/** @type {DragAndDropHandler[]} */
let activeHandlers = [];

/** @type {[string, string][]} Textarea selector to field name mapping */
const TEXTAREA_FIELD_MAP = [
    ['#description_textarea', 'description'],
    ['#firstmessage_textarea', 'first_mes'],
    ['#personality_textarea', 'personality'],
    ['#scenario_pole', 'scenario'],
];

/**
 * Sets up paste and drag-drop handlers for character editor textareas.
 * Called when the character editor is opened.
 */
export function initCharacterMediaHandlers() {
    destroyCharacterMediaHandlers();

    for (const [selector, field] of TEXTAREA_FIELD_MAP) {
        const textarea = document.querySelector(selector);
        if (!textarea) continue;

        // Paste handler
        const handler = /** @param {Event} e */ (e) => {
            const clipboardEvent = /** @type {ClipboardEvent} */ (e);
            if (!clipboardEvent.clipboardData?.files?.length) return;

            const imageFiles = Array.from(clipboardEvent.clipboardData.files).filter(
                f => MEDIA_TYPE.getFromMime(f.type) === MEDIA_TYPE.IMAGE,
            );
            if (imageFiles.length === 0) return;

            clipboardEvent.preventDefault();
            clipboardEvent.stopPropagation();

            (async () => {
                for (const file of imageFiles) {
                    await attachImageToCharacter(file, field);
                }
                toastr.success(t`${imageFiles.length} image(s) attached as reference.`);
                await renderCharacterRefImages();
            })();
        };

        textarea.addEventListener('paste', handler);
        pasteHandlers.set(textarea, handler);

        // Drag-and-drop handler
        const dndHandler = new DragAndDropHandler(selector, async (files) => {
            const imageFiles = files.filter(f => MEDIA_TYPE.getFromMime(f.type) === MEDIA_TYPE.IMAGE);
            for (const file of imageFiles) {
                await attachImageToCharacter(file, field);
            }
            if (imageFiles.length > 0) {
                toastr.success(t`${imageFiles.length} image(s) attached as reference.`);
                await renderCharacterRefImages();
            }
        });
        activeHandlers.push(dndHandler);
    }
}

/**
 * Cleans up paste and drag-drop handlers for character editor textareas.
 */
export function destroyCharacterMediaHandlers() {
    for (const handler of activeHandlers) {
        handler.destroy();
    }
    activeHandlers = [];

    for (const [selector] of TEXTAREA_FIELD_MAP) {
        const textarea = document.querySelector(selector);
        if (!textarea) continue;
        const handler = pasteHandlers.get(textarea);
        if (handler) {
            textarea.removeEventListener('paste', handler);
            pasteHandlers.delete(textarea);
        }
    }
}

/** Field name to display label mapping */
const FIELD_LABELS = {
    'description': 'Desc',
    'first_mes': '1st Msg',
    'personality': 'Pers',
    'scenario': 'Scen',
};

/**
 * Renders the reference images UI in the character editor.
 */
export async function renderCharacterRefImages() {
    const container = document.getElementById('char_ref_images_container');
    if (!container) return;

    container.innerHTML = '';

    if (this_chid === undefined) return;

    const media = getCharacterInlineMedia();
    const template = $(await renderTemplateAsync('charRefImages'));
    const list = template.find('.char_ref_images_list');
    const countSpan = template.find('.char_ref_images_count');

    if (media.length > 0) {
        countSpan.text(`(${media.length})`);
    }

    for (let i = 0; i < media.length; i++) {
        const attachment = media[i];
        const item = $('<div class="char_ref_image_item"></div>');
        item.attr('title', `${attachment.name} (${FIELD_LABELS[attachment.field] || attachment.field})`);

        const img = $('<img>');
        img.attr('src', attachment.url);
        img.attr('alt', attachment.name);
        item.append(img);

        const label = $('<div class="char_ref_image_field_label"></div>');
        label.text(FIELD_LABELS[attachment.field] || attachment.field);
        item.append(label);

        const deleteBtn = $('<button class="char_ref_image_delete"><i class="fa-solid fa-xmark"></i></button>');
        deleteBtn.on('click', async (e) => {
            e.stopPropagation();
            const confirm = await callGenericPopup(t`Remove this reference image?`, POPUP_TYPE.CONFIRM);
            if (confirm !== POPUP_RESULT.AFFIRMATIVE) return;
            await removeCharacterInlineMedia(i);
            await renderCharacterRefImages();
        });
        item.append(deleteBtn);

        // Click to view full size
        item.on('click', function () {
            const fullImg = $('<img>').attr('src', attachment.url).css({ maxWidth: '100%', maxHeight: '80vh' });
            callGenericPopup(fullImg, POPUP_TYPE.TEXT, '', { wide: true, large: true });
        });

        list.append(item);
    }

    // Add button handler
    const addBtn = template.find('.char_ref_images_add');
    const fileInput = template.find('.char_ref_images_input');

    addBtn.on('click', () => fileInput.trigger('click'));
    fileInput.on('change', async function () {
        if (!(this instanceof HTMLInputElement) || !this.files?.length) return;
        for (const file of this.files) {
            await attachImageToCharacter(file, 'description');
        }
        if (this.files.length > 0) {
            toastr.success(t`${this.files.length} image(s) attached as reference.`);
        }
        await renderCharacterRefImages();
    });

    container.appendChild(template.get(0));
}

/**
 * Initialize event listeners for character media management.
 */
export function initCharacterMedia() {
    eventSource.on(event_types.CHARACTER_EDITOR_OPENED, () => {
        initCharacterMediaHandlers();
        renderCharacterRefImages();
    });
}
