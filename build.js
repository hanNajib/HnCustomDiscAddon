const JavaScriptObfuscator = require('javascript-obfuscator');
const fs = require('fs');
const path = require('path');

// --- KONFIGURASI ---
const inputDir = './scriptorigin'; // Folder sumber kodemu
const outputDir = './scripts';   // Folder hasil akhir untuk game

// Fungsi rekursif untuk mencari semua file .js di folder dan sub-folder
function getAllJSFiles(dirPath, arrayOfFiles) {
    const files = fs.readdirSync(dirPath);
    arrayOfFiles = arrayOfFiles || [];

    files.forEach(function(file) {
        const fullPath = path.join(dirPath, file);
        if (fs.statSync(fullPath).isDirectory()) {
            arrayOfFiles = getAllJSFiles(fullPath, arrayOfFiles);
        } else {
            if (file.endsWith('.js')) {
                arrayOfFiles.push(fullPath);
            }
        }
    });

    return arrayOfFiles;
}

function obfuscateAllFiles() {
    console.log(`Memulai proses Obfuscation untuk SEMUA file di folder "${inputDir}"...\n`);

    try {
        // Cek apakah folder scripts ada
        if (!fs.existsSync(inputDir)) {
            console.error(`❌ Folder "${inputDir}" tidak ditemukan! Pastikan foldernya ada.`);
            return;
        }

        const allFiles = getAllJSFiles(inputDir);

        if (allFiles.length === 0) {
            console.log("❌ Tidak ada file .js yang ditemukan di dalam folder scripts.");
            return;
        }

        allFiles.forEach(file => {
            // Menentukan lokasi file output agar strukturnya sama persis
            const relativePath = path.relative(inputDir, file);
            const outputPath = path.join(outputDir, relativePath);

            // Membuat sub-folder di dalam dist/ jika belum ada
            const outDir = path.dirname(outputPath);
            if (!fs.existsSync(outDir)) {
                fs.mkdirSync(outDir, { recursive: true });
            }

            console.log(`⏳ Memproses: ${relativePath}...`);

            // Membaca isi file asli
            const code = fs.readFileSync(file, 'utf-8');

            // Mengacak kode
            const obfuscationResult = JavaScriptObfuscator.obfuscate(code, {
                compact: true,
                controlFlowFlattening: true,
                controlFlowFlatteningThreshold: 0.75,
                deadCodeInjection: true,
                deadCodeInjectionThreshold: 0.4,
                stringArray: true,
                stringArrayEncoding: ['base64'],
                stringArrayThreshold: 0.75,
                renameGlobals: false // Wajib false agar import/export dan fungsi Minecraft tidak rusak
            });

            // Menyimpan file hasil acakan ke folder dist/
            fs.writeFileSync(outputPath, obfuscationResult.getObfuscatedCode());
            console.log(`✅ Selesai: ${outputPath}`);
        });

        console.log(`\n🎉 BERHASIL! Total ${allFiles.length} file dari "${inputDir}" sudah diacak dan siap dipakai di "${outputDir}".`);

    } catch (error) {
        console.error("\n❌ GAGAL: Terjadi kesalahan saat proses. Detail error:", error);
    }
}

// Jalankan fungsi utama
obfuscateAllFiles();