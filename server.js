const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const sqlite3 = require('sqlite3').verbose();
const path = require('path');
const fs = require('fs');
const multer = require('multer');

const app = express();
const server = http.createServer(app);
const io = new Server(server);
const port = 3000;

// --- Database Setup ---
const db = new sqlite3.Database(path.join(__dirname, 'studio_queue.db'), (err) => {
    if (err) {
        console.error('Error opening database:', err.message);
    } else {
        console.log('Connected to the SQLite database.');
        db.run(`
    CREATE TABLE IF NOT EXISTS media (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        student_id INTEGER NOT NULL,
        file_path TEXT NOT NULL,
        file_type TEXT NOT NULL,
        timestamp DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY(student_id) REFERENCES queue(id)
    )
`);

        db.run(`
            CREATE TABLE IF NOT EXISTS queue (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    email TEXT NOT NULL,
    student_id TEXT UNIQUE NOT NULL,
    homeroom TEXT NOT NULL,
    timestamp DATETIME DEFAULT CURRENT_TIMESTAMP,
    status TEXT DEFAULT 'waiting',
    assigned_to TEXT NULL,
    station_location TEXT NULL,
    sd_card_id TEXT NULL,
    team TEXT NULL,
    replacement_needed BOOLEAN DEFAULT 0,
    photo_path TEXT NULL
);

        `, (createErr) => {
            if (createErr) console.error('Error creating table:', createErr.message);
        });
    }
});

// --- File Upload Setup (Webcam Photos) ---
const UPLOAD_DIR = path.join(__dirname, 'studentPhotos');
if (!fs.existsSync(UPLOAD_DIR)) {
    fs.mkdirSync(UPLOAD_DIR);
}
const MEDIA_DIR = path.join(__dirname, 'studentMedia');
if (!fs.existsSync(MEDIA_DIR)) {
    fs.mkdirSync(MEDIA_DIR);
}
app.use('/studentMedia', express.static(MEDIA_DIR));


// Configure Multer for in-memory storage for file manipulation before saving
const storage = multer.memoryStorage();
const upload = multer({ storage: storage });

// --- Express Middleware ---
app.use(express.static('public')); // Serve frontend HTML files from 'public' folder
app.use(express.json()); // For parsing application/json bodies
app.use('/studentPhotos', express.static(UPLOAD_DIR)); // Serve uploaded photos

// --- Utility: Get and Broadcast Queue State ---
const getQueueState = () => {
    return new Promise((resolve, reject) => {
        // Query the entire queue, ordered by status (priority: assigned, then waiting), and then by timestamp (FIFO)
        const sql = `
            SELECT id, name, student_id, homeroom, status, assigned_to, station_location
            FROM queue
            WHERE status IN ('waiting', 'assigned')
            ORDER BY 
                CASE status 
                    WHEN 'assigned' THEN 1 
                    WHEN 'waiting' THEN 2 
                    ELSE 3 
                END, 
                timestamp ASC;
        `;
        db.all(sql, [], (err, rows) => {
            if (err) {
                console.error('Database query error:', err.message);
                return reject(err);
            }
            resolve(rows);
        });
    });
};

const broadcastQueueUpdate = async () => {
    try {
        const queueData = await getQueueState();
        // Emit the data to all connected clients (queue display and photographers)
        io.emit('queue_update', queueData);
        console.log('Queue state broadcasted.');
    } catch (error) {
        console.error('Failed to broadcast queue update:', error.message);
    }
};

// --- API Endpoints ---

// 1. Kiosk: Add a student to the queue
app.post('/api/queue/add', (req, res) => {
    const { name, email, student_id, homeroom } = req.body;
    if (!name || !email || !student_id || !homeroom) {
        return res.status(400).send({ message: 'Missing required fields.' });
    }

    const sql = `INSERT INTO queue (name, email, student_id, homeroom) VALUES (?, ?, ?, ?)`;
    db.run(sql, [name, email, student_id, homeroom], function (err) {
        if (err) {
            console.error('DB Insert Error:', err.message);
            // Handle unique ID constraint violation (student already exists)
            if (err.message.includes('UNIQUE constraint failed')) {
                 return res.status(409).send({ message: 'Student ID already in queue.' });
            }
            return res.status(500).send({ message: 'Database error.' });
        }
        broadcastQueueUpdate();
        res.status(201).send({ message: 'Added to queue successfully.', id: this.lastID });
    });
});

// 2. Photographer: Claim a student from the queue
app.post('/api/photographer/claim', (req, res) => {
    const { id, photographer, station } = req.body;
    if (!id || !photographer || !station) {
        return res.status(400).send({ message: 'Missing required fields for claim.' });
    }

    const sql = `UPDATE queue SET status = 'assigned', assigned_to = ?, station_location = ? WHERE id = ? AND status = 'waiting'`;
    db.run(sql, [photographer, station, id], function (err) {
        if (err) {
            console.error('DB Update Error:', err.message);
            return res.status(500).send({ message: 'Database error during claim.' });
        }
        if (this.changes === 0) {
            return res.status(404).send({ message: 'Student not found or already assigned/completed.' });
        }
        broadcastQueueUpdate();
        res.status(200).send({ message: 'Student claimed successfully.' });
    });
});


// 3. Photographer: Upload webcam photo and complete session details
app.post('/api/photographer/upload-and-complete', upload.single('webcam_photo'), (req, res) => {
    const { id, sd_card_id, team, replacement_needed, student_name } = req.body;

    if (!id || !sd_card_id || !team || !req.file) {
        return res.status(400).send({ message: 'Missing required session data or photo.' });
    }

    // Sanitize filename and define path: studentPhotos/(firstname_lastname).png
    const sanitizedName = student_name.replace(/[^a-z0-9]/gi, '_').toLowerCase();
    const filename = `${sanitizedName}_${Date.now()}.png`;
    const filepath = path.join(UPLOAD_DIR, filename);

    // Save the image buffer to the file system
    fs.writeFileSync(filepath, req.file.buffer);
    const relativePhotoPath = `/studentPhotos/${filename}`; // Path for web access

    const replacementFlag = replacement_needed === 'true' ? 1 : 0;

    const sql = `
        UPDATE queue 
        SET 
            status = 'completed', 
            sd_card_id = ?, 
            team = ?, 
            replacement_needed = ?, 
            photo_path = ?
        WHERE id = ? AND status = 'assigned'
    `;

    db.run(sql, [sd_card_id, team, replacementFlag, relativePhotoPath, id], function (err) {
        if (err) {
            console.error('DB Completion Error:', err.message);
            return res.status(500).send({ message: 'Database error during session completion.' });
        }
        if (this.changes === 0) {
            return res.status(404).send({ message: 'Student not found or not in assigned status.' });
        }
        broadcastQueueUpdate();
        res.status(200).send({ message: 'Session completed and photo uploaded successfully.', path: relativePhotoPath });
    });
});
app.get('/api/students/browse', (req, res) => {
    const sqlStudents = `
        SELECT id, name, email, student_id, homeroom, timestamp,
               status, assigned_to, station_location, sd_card_id,
               replacement_needed, photo_path, team
        FROM queue
        ORDER BY timestamp DESC
    `;

    db.all(sqlStudents, [], (err, students) => {
        if (err) {
            console.error('Browse Error:', err.message);
            return res.status(500).send({ message: 'Database error during browse.' });
        }

        if (students.length === 0) {
            return res.json([]);
        }

        // Get all media entries for these students
        const studentIds = students.map(s => s.id);
        const placeholders = studentIds.map(() => '?').join(',');
        
        const sqlMedia = `
            SELECT id, student_id, file_path, file_type, timestamp
            FROM media
            WHERE student_id IN (${placeholders})
        `;

        db.all(sqlMedia, studentIds, (mediaErr, mediaRows) => {
            if (mediaErr) {
                console.error('Media Lookup Error:', mediaErr.message);
                return res.status(500).send({ message: 'Error loading media.' });
            }

            // Attach media to students
            const result = students.map(s => ({
                ...s,
                media: mediaRows.filter(m => m.student_id === s.id)
            }));

            res.json(result);
        });
    });
});
const mediaStorage = multer.diskStorage({
    destination: (req, file, cb) => cb(null, MEDIA_DIR),
    filename: (req, file, cb) => {
        const unique = Date.now() + '-' + Math.round(Math.random() * 1e9);
        cb(null, `${unique}-${file.originalname}`);
    }
});

const mediaUpload = multer({ storage: mediaStorage });

app.post('/api/students/upload-media', mediaUpload.array('media_files', 20), (req, res) => {
    const { student_id } = req.body;

    if (!student_id || !req.files.length) {
        return res.status(400).send({ message: 'Missing student_id or no files uploaded.' });
    }

    const entries = req.files.map(file => ({
        student_id: student_id,
        file_path: `/studentMedia/${file.filename}`,
        file_type: file.mimetype
    }));

    // Insert all files
    const sql = `
        INSERT INTO media (student_id, file_path, file_type)
        VALUES (?, ?, ?)
    `;
    
    const insertMedia = () => {
        let pending = entries.length;
        entries.forEach(entry => {
            db.run(sql, [entry.student_id, entry.file_path, entry.file_type], err => {
                if (err) console.error('Media Insert Error:', err.message);
                if (--pending === 0) {
                    return res.json({ message: 'Media uploaded successfully.', files: entries });
                }
            });
        });
    };

    insertMedia();
});
app.delete('/api/students/delete-media/:mediaId', (req, res) => {
    const mediaId = req.params.mediaId;

    const lookup = `SELECT file_path FROM media WHERE id = ?`;
    db.get(lookup, [mediaId], (err, row) => {
        if (err || !row) return res.status(404).send({ message: 'Media not found.' });

        const fullPath = path.join(__dirname, row.file_path);

        db.run(`DELETE FROM media WHERE id = ?`, [mediaId], deleteErr => {
            if (deleteErr) return res.status(500).send({ message: 'DB error while deleting.' });

            // Remove file
            fs.unlink(fullPath, () => {});

            res.send({ message: 'Media deleted.' });
        });
    });
});

app.get('/api/students/:id', (req, res) => {
    const studentId = req.params.id;

    const sqlStudent = `
        SELECT id, name, email, student_id, homeroom, timestamp,
               status, assigned_to, station_location, sd_card_id,
               replacement_needed, photo_path, team
        FROM queue
        WHERE id = ?
    `;

    db.get(sqlStudent, [studentId], (err, student) => {
        if (err) return res.status(500).send({ message: 'DB error' });
        if (!student) return res.status(404).send({ message: 'Student not found' });

        const sqlMedia = `SELECT id, student_id, file_path, file_type, timestamp 
                          FROM media WHERE student_id = ?`;
        db.all(sqlMedia, [student.id], (err2, mediaRows) => {
            if (err2) return res.status(500).send({ message: 'DB error fetching media' });

            student.media = mediaRows;
            res.json(student);
        });
    });
});

// --- Socket.IO Real-Time Communication ---
io.on('connection', (socket) => {
    console.log('A client connected.');

    // Send the current queue state immediately upon connection
    broadcastQueueUpdate();

    socket.on('disconnect', () => {
        console.log('A client disconnected.');
    });
});

// Start the server
server.listen(port, () => {
    console.log(`Server running at http://localhost:${port}`);
    console.log(`Kiosk Input: http://localhost:${port}/kiosk-input.html`);
    console.log(`Photographer: http://localhost:${port}/photographer-interface.html`);
    console.log(`Admin: http://localhost:${port}/admin-browser.html`);
    console.log(`Queue Display: http://localhost:${port}/queue-display.html`);
});