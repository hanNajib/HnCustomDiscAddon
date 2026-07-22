import { world, system, ItemStack } from "@minecraft/server";
import { ActionFormData, ModalFormData, MessageFormData } from "@minecraft/server-ui";
import { playMusicAt, stopMusicAt, getSongDuration } from './musicEngine.js';

// --- CONFIG & CACHE ---
const activeJukes = new Map(); // Stores { key: timeoutId }
const CONVERTER_LINK = "bit.ly/hncustomdisc";
const DB_DEFAULT_LOC = { x: 0, y: -64, z: 0 };
let dbLocation = DB_DEFAULT_LOC;
const playerBuffers = new Map();

// Helper to create location keys
const getJukeKey = (l) => `juke_${Math.floor(l.x)}_${Math.floor(l.y)}_${Math.floor(l.z)}`;

/**
 * Determines disc color based on data hash (Limit 64 chars)
 */
function stringToColor(str) {
    let hash = 0;
    const limit = Math.min(str.length, 64);
    for (let i = 0; i < limit; i++) {
        hash = str.charCodeAt(i) + ((hash << 5) - hash);
    }
    return {
        red: Math.abs((hash & 0xFF0000) >> 16) / 255,
        green: Math.abs((hash & 0x00FF00) >> 8) / 255,
        blue: Math.abs(hash & 0x0000FF) / 255
    };
}

// --- JUKEBOX DATA STORAGE HELPER (CENTRALIZED) ---
let activeJukesData = null;

function loadJukeData() {
    if (activeJukesData !== null) return;
    const raw = world.getDynamicProperty("hn:active_jukeboxes");
    if (!raw) {
        activeJukesData = {};
        return;
    }
    try {
        activeJukesData = JSON.parse(raw);
    } catch {
        activeJukesData = {};
    }
}

function setJukeData(key, dataObj) {
    loadJukeData();
    if (!dataObj) {
        delete activeJukesData[key];
    } else {
        activeJukesData[key] = dataObj;
    }
    world.setDynamicProperty("hn:active_jukeboxes", JSON.stringify(activeJukesData));
}

function getJukeData(key) {
    loadJukeData();
    return activeJukesData[key] || null;
}

function cleanup(key) {
    stopMusicAt(key);
    setJukeData(key, undefined);

    const timeoutId = activeJukes.get(key);
    if (timeoutId !== undefined) {
        system.clearRun(timeoutId);
        activeJukes.delete(key);
    }
}

// --- TICKING AREA & DATABASE INITIALIZATION ---
function getDatabaseLocation() {
    const raw = world.getDynamicProperty("hn:db_coord");
    if (raw) {
        try {
            return JSON.parse(raw);
        } catch {}
    }
    return DB_DEFAULT_LOC;
}

function setDatabaseLocation(loc) {
    dbLocation = loc;
    world.setDynamicProperty("hn:db_coord", JSON.stringify(loc));
}

system.run(() => {
    const overworld = world.getDimension("overworld");
    try {
        // Try creating standard ticking area at 0, -64, 0
        overworld.runCommand(
            `tickingarea add ${DB_DEFAULT_LOC.x} ${DB_DEFAULT_LOC.y} ${DB_DEFAULT_LOC.z} ${DB_DEFAULT_LOC.x} ${DB_DEFAULT_LOC.y} ${DB_DEFAULT_LOC.z} hn_song_db true`
        );
        setDatabaseLocation(DB_DEFAULT_LOC);
    } catch (err) {
        try {
            const res = overworld.runCommand("tickingarea list");
            const statusMsg = res.statusMessage || "";
            if (statusMsg.includes("hn_song_db")) {
                setDatabaseLocation(DB_DEFAULT_LOC);
            } else {
                // Parse coordinates of any active tickingarea coords
                const match = statusMsg.match(/\{(-?\d+),\s*(-?\d+),\s*(-?\d+)\}/);
                if (match) {
                    const activeLoc = {
                        x: parseInt(match[1]),
                        y: parseInt(match[2]),
                        z: parseInt(match[3])
                    };
                    setDatabaseLocation(activeLoc);
                } else {
                    setDatabaseLocation(DB_DEFAULT_LOC);
                }
            }
        } catch {
            setDatabaseLocation(DB_DEFAULT_LOC);
        }
    }
    dbLocation = getDatabaseLocation();
});

// --- WORLD SONG LIBRARY HELPER CRUD FUNCTIONS ---
function getLibrarySongs() {
    const dimension = world.getDimension("overworld");
    const entities = dimension.getEntities({ type: "hn:song_db_node" });
    const songs = [];
    for (const ent of entities) {
        const name = ent.getDynamicProperty("s_name");
        const data = ent.getDynamicProperty("s_data");
        if (name && data) {
            songs.push({ name, data, id: ent.id, entity: ent });
        }
    }
    return songs;
}

function saveSongToLibrary(name, data, player) {
    const songs = getLibrarySongs();
    const existing = songs.find(s => s.name.toLowerCase() === name.toLowerCase());

    if (existing) {
        existing.entity.setDynamicProperty("s_data", data);
        return { success: true, isNew: false };
    } else {
        const loc = getDatabaseLocation();
        const dimension = world.getDimension("overworld");
        try {
            const ent = dimension.spawnEntity("hn:song_db_node", loc);
            ent.setDynamicProperty("s_name", name);
            ent.setDynamicProperty("s_data", data);
            return { success: true, isNew: true };
        } catch (err) {
            // Fallback to spawning at player's location if the db coordinate chunk is unloaded
            if (player) {
                try {
                    const ent = player.dimension.spawnEntity("hn:song_db_node", player.location);
                    ent.setDynamicProperty("s_name", name);
                    ent.setDynamicProperty("s_data", data);
                    return { success: true, isNew: true, temporary: true };
                } catch {}
            }
            return { success: false, error: err.message };
        }
    }
}

function deleteSongFromLibrary(entityId) {
    const songs = getLibrarySongs();
    const target = songs.find(s => s.id === entityId);
    if (target) {
        target.entity.remove();
        return true;
    }
    return false;
}

// --- JUKEBOX CORE LOGIC ---

world.beforeEvents.playerInteractWithBlock.subscribe(ev => {
    const { block, itemStack, player: p } = ev;

    if (block.typeId === "minecraft:cauldron" && itemStack?.typeId === "hn:custom_disc") {
        ev.cancel = true;
        return;
    }

    if (block.typeId !== "minecraft:jukebox") return;

    const j = block.getComponent("minecraft:record_player");
    const k = getJukeKey(block.location);

    if (j?.getRecord() && itemStack?.typeId === "hn:custom_disc") return;

    if (itemStack?.typeId === "hn:custom_disc") {
        const sData = itemStack.getDynamicProperty("s_data");
        if (sData) {
            setJukeData(k, {
                data: sData,
                name: itemStack.getDynamicProperty("s_name") ?? "Unknown",
                isCustom: true
            });
        } else {
            // EMPTY DISC VALIDATION: Cancel interaction if disc has no data
            ev.cancel = true;
            if (p) p.sendMessage("§cThis disc is empty! Sneak + Interact to burn a track first.");
            return;
        }
    } else {
        setJukeData(k, { isCustom: false });
    }
});

world.afterEvents.playerInteractWithBlock.subscribe(ev => {
    const { block, player: p } = ev;
    if (block.typeId !== "minecraft:jukebox") return;

    const k = getJukeKey(block.location);
    const j = block.getComponent("minecraft:record_player");

    system.run(() => {
        const jukeInfo = getJukeData(k);

        if (!jukeInfo?.isCustom || !j.getRecord()) {
            cleanup(k);
            return;
        }

        if (activeJukes.has(k)) return;

        // Stop the vanilla 'cat' record sound around the jukebox
        try {
            block.dimension.runCommand(`stopsound @a[x=${block.location.x},y=${block.location.y},z=${block.location.z},rm=0,r=32] record.cat`);
        } catch (e) {}

        const dur = getSongDuration(jukeInfo.data);
        playMusicAt(block.dimension, block.location, jukeInfo.data, k);
        p.onScreenDisplay.setActionBar({ rawtext: [{ text: "§5" }, { translate: "record.nowPlaying", with: [jukeInfo.name] }] });

        const rId = system.runTimeout(() => {
            if (block.isValid && block.typeId === "minecraft:jukebox") {
                const recordComp = block.getComponent("minecraft:record_player");
                if (recordComp?.getRecord()) recordComp.ejectRecord();
            }
            cleanup(k);
        }, dur);

        activeJukes.set(k, rId);
    });
});

// --- HANDLING DESTRUCTION (ANTILEAK) ---

// 1. Destroyed by Player
world.afterEvents.playerBreakBlock.subscribe(ev => {
    if (ev.brokenBlockPermutation.typeId === "minecraft:jukebox") {
        cleanup(getJukeKey(ev.block.location));
    }
});

/**
 * 3. Destroyed by Fire, /setblock, explosions, or record pulled out by Hopper.
 * Polling every 2 seconds (40 ticks) ONLY on jukeboxes currently playing music.
 */
system.runInterval(() => {
    for (const key of activeJukes.keys()) {
        const [_, x, y, z] = key.split('_').map(Number);
        const loc = { x, y, z };

        const block = world.getDimension("overworld").getBlock(loc);

        if (!block || !block.isValid || block.typeId !== "minecraft:jukebox") {
            cleanup(key);
            continue;
        }

        const recordComp = block.getComponent("minecraft:record_player");
        if (!recordComp || !recordComp.getRecord()) {
            cleanup(key);
        }
    }
}, 40);

// --- DATABASE POSITION ANCHORING (Mitigasi /tp @e) ---
system.runInterval(() => {
    const loc = getDatabaseLocation();
    const dimension = world.getDimension("overworld");
    const entities = dimension.getEntities({ type: "hn:song_db_node" });
    
    for (const ent of entities) {
        const entLoc = ent.location;
        const distSq = Math.pow(entLoc.x - loc.x, 2) + Math.pow(entLoc.y - loc.y, 2) + Math.pow(entLoc.z - loc.z, 2);
        if (distSq > 1) {
            try {
                ent.teleport(loc, { dimension: dimension });
            } catch {}
        }
    }
}, 20); // Cek setiap 1 detik (20 ticks)

// --- DISC ENCODER & LIBRARY UI ---

async function openBurner(p, slot) {
    const inv = p.getComponent("inventory").container;
    const item = inv.getItem(slot);
    if (!item) return;

    const oldN = item.getDynamicProperty("s_name") ?? "Unknown Track";
    const oldD = item.getDynamicProperty("s_data");
    const isLocked = item.getDynamicProperty("s_locked") || false;
    const owner = item.getDynamicProperty("s_owner");

    // Check if there is data in the buffer
    const currentBuffer = playerBuffers.get(p.id) || { name: "", data: "" };

    const menu = new ActionFormData().title("§0Disc Encoder");

    let statusBody = "";
    if (oldD) {
        statusBody = `Status: ${isLocked ? "§cLocked" : "§aWritten"}\nTrack: §7${oldN}`;
        if (owner) statusBody += `\n§dOwner: ${owner}`;
    } else {
        statusBody = "Status: §8Empty";
        statusBody += `\n\n§7Generate disc data at:\n§b${CONVERTER_LINK}`;
    }

    if (currentBuffer.data.length > 0) {
        statusBody += `\n\n§eBuffer: ${currentBuffer.data.length} chars\n§7(Ready to Burn)`;
        if (!oldD) statusBody += `\n\n§7Generate disc data at:\n§b${CONVERTER_LINK}`;
    }

    menu.body(statusBody);
    menu.divider();
    const actionMap = [];

    if (!isLocked) {
        // Buffer Add Button 
        if (currentBuffer.data.length === 0 && !oldD) {
            menu.button(`§bAdd Data to Buffer\n§8[Paste Data]`, "textures/ui/plus");
            actionMap.push("buffer_add");
            menu.button("§dWorld Song Library\n§8[Buka Library]", "textures/ui/book_portfolio");
            actionMap.push("open_library");
        }

        // Burn / Clear Buffer Button
        if (currentBuffer.data.length > 0) {
            menu.button(`§bAdd Data to Buffer\n§8[Paste Data]`, "textures/ui/plus");
            actionMap.push("buffer_add");
            menu.button("§6Burn Buffer to Disc", "textures/ui/realms_slot_check");
            actionMap.push("burn_buffer");
            menu.button("§cClear Buffer", "textures/ui/trash_default");
            actionMap.push("buffer_clear");
        }

        if (oldD) {
            menu.button("Rename Track", "textures/ui/pencil_edit_icon"); actionMap.push("rename");
            menu.button("Clone Disc", "textures/ui/copy"); actionMap.push("clone");
            menu.button("Lock Disc", "textures/ui/lock"); actionMap.push("lock");
            menu.button("Format Disc", "textures/ui/trash_default"); actionMap.push("format");
            
            menu.button("§6Simpan ke Library", "textures/ui/download_backup");
            actionMap.push("save_to_library");
            menu.button("§dWorld Song Library", "textures/ui/book_portfolio");
            actionMap.push("open_library");
        }
    } else {
        menu.button("Clone Disc", "textures/ui/copy"); actionMap.push("clone");

        if (p.name === owner) {
            menu.button("§aUnlock Disc", "textures/ui/lock"); actionMap.push("unlock");
        }
        
        menu.button("§dWorld Song Library", "textures/ui/book_portfolio");
        actionMap.push("open_library");
    }

    const res = await menu.show(p);
    if (res.canceled) return;

    const action = actionMap[res.selection];

    if (action === "buffer_add") {
        const buffRes = await new ModalFormData()
            .title("Add to Buffer")
            .textField("Track Name", "Can be left empty...", { defaultValue: currentBuffer.name, tooltip: "Auto extracted from pasted data" })
            .textField(`Paste Part Data\n(Current: ${currentBuffer.data.length} chars)`, "Paste here...")
            .show(p);

        if (buffRes.canceled) return openBurner(p, slot);

        const [inputName, pastedData] = buffRes.formValues;

        if (pastedData) {
            let actualData = pastedData;
            let extractedName = inputName;

            if (pastedData.includes("|")) {
                const parts = pastedData.split("|");
                extractedName = parts[0];
                actualData = parts[1];
            }

            // DATA VALIDATION: Ensure pasted string only contains valid Base62 and '+' characters
            const isValid = /^[a-zA-Z0-9+]+$/.test(actualData);
            if (!isValid) {
                p.sendMessage("§cError: Invalid characters detected in pasted data! Make sure you copied it correctly without spaces.");
                p.playSound("note.bass");
                return openBurner(p, slot);
            }

            currentBuffer.name = extractedName || currentBuffer.name || "Custom Track";
            currentBuffer.data += actualData;
            playerBuffers.set(p.id, currentBuffer);
            p.sendMessage(`§aSuccessfully added ${actualData.length} characters to the buffer.`);
        }
        return openBurner(p, slot);

    } else if (action === "burn_buffer") {
        const { name, data } = currentBuffer;

        const disc = new ItemStack("hn:custom_disc");
        disc.nameTag = "§eMusic Disc";
        disc.setDynamicProperty("s_data", data);
        disc.setDynamicProperty("s_name", name);
        disc.setLore([`§7${name}`, "§8[Hn-Bit Encoded]", `§8Length: ${data.length}`]);

        const dye = disc.getComponent("minecraft:dyeable");
        if (dye) dye.color = stringToColor(data);

        inv.setItem(slot, disc);
        playerBuffers.delete(p.id);
        p.playSound("block.furnace.fire_crackle");
        p.sendMessage("§aDisc successfully encoded!");

    } else if (action === "buffer_clear") {
        playerBuffers.delete(p.id);
        p.sendMessage("§eBuffer cleared.");
        return openBurner(p, slot);

    } else if (action === "rename") {
        const renRes = await new ModalFormData()
            .title("Rename Track")
            .textField("New Name", "Enter track name...", { defaultValue: oldN, tooltip: "This is just a display name and does not affect the music data." })
            .show(p);

        if (renRes.canceled || !renRes.formValues[0]) return;

        const newName = renRes.formValues[0];
        item.setDynamicProperty("s_name", newName);

        const newLore = [`§7${newName}`, "§8[Hn-Bit Encoded]"];
        item.setLore(newLore);

        inv.setItem(slot, item);
        p.playSound("use.wood");

    } else if (action === "lock") {
        const confirmMsg = await new MessageFormData()
            .title("Lock Confirmation")
            .body(`Are you sure you want to lock the track "§7${oldN}§r"?\n\nLocked discs cannot be renamed, formatted, or overwritten by other players.\n\nYour name (§d${p.name}§r) will be set as the Owner. You can unlock it later.`)
            .button1("Cancel")
            .button2("Lock Track")
            .show(p);

        if (confirmMsg.canceled || confirmMsg.selection === 0) {
            return openBurner(p, slot);
        }

        item.setDynamicProperty("s_locked", true);
        item.setDynamicProperty("s_owner", p.name);

        item.setLore([`§7${oldN}`, "§c[Locked]", `§d[Owner: ${p.name}]`]);
        inv.setItem(slot, item);

        p.playSound("block.anvil.use");
        p.sendMessage("§aTrack locked successfully!");

    } else if (action === "unlock") {
        item.setDynamicProperty("s_locked", false);
        item.setDynamicProperty("s_owner", undefined);

        const newLore = [`§7${oldN}`, "§8[Hn-Bit Encoded]"];
        item.setLore(newLore);

        inv.setItem(slot, item);
        p.playSound("random.break");
        p.sendMessage("§aTrack unlocked successfully.");

    } else if (action === "format") {
        const disc = new ItemStack("hn:custom_disc");
        disc.nameTag = "§eBlank Disc";
        disc.setLore(["§8[Blank Disc]"]);
        inv.setItem(slot, disc);
        p.playSound("random.fizz");

    } else if (action === "clone") {
        let emptySlot = -1;
        for (let i = 0; i < inv.size; i++) {
            const it = inv.getItem(i);
            if (it?.typeId === "hn:custom_disc" && !it.getDynamicProperty("s_data")) {
                emptySlot = i; break;
            }
        }
        if (emptySlot === -1) return p.sendMessage("§cNo blank disc found!");

        const clone = item.clone();
        clone.amount = 1;
        const blank = inv.getItem(emptySlot);
        if (blank.amount > 1) {
            blank.amount -= 1;
            inv.setItem(emptySlot, blank);
        } else {
            inv.clearSlot(emptySlot);
        }
        
        const remainder = inv.addItem(clone);
        if (remainder) {
            p.dimension.spawnItem(remainder, p.location);
            p.sendMessage("§eInventori penuh! Piringan hasil klon dijatuhkan di tanah.");
        }
        p.playSound("random.levelup");
        
    } else if (action === "open_library") {
        return openLibrary(p, slot);
        
    } else if (action === "save_to_library") {
        const saveRes = saveSongToLibrary(oldN, oldD, p);
        if (saveRes.success) {
            p.playSound("random.levelup");
            if (saveRes.isNew) {
                p.sendMessage(`§aBerhasil menyimpan lagu "§e${oldN}§a" ke Perpustakaan Dunia!`);
            } else {
                p.sendMessage(`§eLagu "§f${oldN}§e" sudah ada di Perpustakaan Dunia. Data diperbarui!`);
            }
        } else {
            p.sendMessage(`§cError saat menyimpan lagu: ${saveRes.error}`);
            p.playSound("note.bass");
        }
        return openBurner(p, slot);
    }
}

// --- LIBRARY UI PAGES ---

async function openLibrary(p, slot) {
    const songs = getLibrarySongs();

    const menu = new ActionFormData().title("§dWorld Song Library");

    if (songs.length === 0) {
        menu.body("§7Perpustakaan lagu kosong. Simpan lagu dari piringan hitam terlebih dahulu untuk mengisi database.");
        menu.button("Kembali", "textures/ui/left_arrow");

        const res = await menu.show(p);
        if (res.canceled) return;
        return openBurner(p, slot);
    }

    menu.body(`§7Terdapat §e${songs.length} lagu §7tersimpan di dunia ini.\nPilih lagu untuk membakar atau mengelolanya.`);

    for (const song of songs) {
        menu.button(`§0${song.name}\n§8[Data: ${song.data.length} karakter]`, "textures/items/record_13");
    }
    menu.button("§cKembali", "textures/ui/left_arrow");

    const res = await menu.show(p);
    if (res.canceled) return;

    const selection = res.selection;
    if (selection === songs.length) {
        return openBurner(p, slot);
    }

    const selectedSong = songs[selection];
    return openSongDetails(p, slot, selectedSong);
}

async function openSongDetails(p, slot, song) {
    const inv = p.getComponent("inventory").container;
    const item = inv.getItem(slot);

    const details = new ActionFormData()
        .title(`§9Info: ${song.name}`)
        .body(`§eNama Lagu: §f${song.name}\n§eUkuran Data: §7${song.data.length} karakter\n\n§7Pilih tindakan di bawah ini:`);

    const actionMap = [];

    const isBlank = item && item.typeId === "hn:custom_disc" && !item.getDynamicProperty("s_data");
    const isLocked = item && item.getDynamicProperty("s_locked");

    if (isBlank && !isLocked) {
        details.button("§6Bakar ke Piringan Hitam", "textures/ui/realms_slot_check");
        actionMap.push("burn");
    } else {
        details.button("§8Bakar ke Piringan (Butuh Blank Disc)", "textures/ui/realms_slot_check");
        actionMap.push("burn_disabled");
    }

    details.button("§cBatalkan / Hapus Lagu dari Library", "textures/ui/trash_default");
    actionMap.push("delete");

    details.button("Kembali", "textures/ui/left_arrow");
    actionMap.push("back");

    const res = await details.show(p);
    if (res.canceled) return openLibrary(p, slot);

    const action = actionMap[res.selection];

    if (action === "burn") {
        const currentItem = inv.getItem(slot);
        if (!currentItem || currentItem.typeId !== "hn:custom_disc" || currentItem.getDynamicProperty("s_data")) {
            p.sendMessage("§cError: Kamu harus memegang Blank Disc di slot aktif!");
            return openSongDetails(p, slot, song);
        }

        currentItem.nameTag = "§eMusic Disc";
        currentItem.setDynamicProperty("s_data", song.data);
        currentItem.setDynamicProperty("s_name", song.name);
        currentItem.setLore([`§7${song.name}`, "§8[Hn-Bit Encoded]", `§8Length: ${song.data.length}`]);

        const dye = currentItem.getComponent("minecraft:dyeable");
        if (dye) dye.color = stringToColor(song.data);

        inv.setItem(slot, currentItem);
        p.playSound("block.furnace.fire_crackle");
        p.sendMessage(`§aBerhasil membakar lagu "§e${song.name}§a" ke piringan!`);
        return openBurner(p, slot);

    } else if (action === "delete") {
        const confirm = await new MessageFormData()
            .title("Konfirmasi Hapus")
            .body(`Apakah kamu yakin ingin menghapus lagu "§e${song.name}§r" dari Library Dunia?\n\nTindakan ini tidak bisa dibatalkan!`)
            .button1("Batal")
            .button2("§cHapus Lagu")
            .show(p);

        if (!confirm.canceled && confirm.selection === 1) {
            deleteSongFromLibrary(song.id);
            p.sendMessage(`§eLagu "§f${song.name}§e" telah dihapus dari Library.`);
            p.playSound("random.break");
        }
        return openLibrary(p, slot);

    } else {
        return openLibrary(p, slot);
    }
}

// --- ITEM USE TRIGGER ---

world.beforeEvents.itemUse.subscribe(ev => {
    if (ev.itemStack?.typeId === "hn:custom_disc" && ev.source.isSneaking) {
        system.run(() => openBurner(ev.source, ev.source.selectedSlotIndex));
    }
});