require("dotenv").config();

const express = require("express");
const cors = require("cors");
const mysql = require("mysql2/promise");
const multer = require("multer");
const path = require("path");
const fs = require("fs");
const sharp = require("sharp");

const app = express();

// ======================================================
// SERVER CONFIGURATION
// ======================================================

const PORT = 5000;
const HOST = "0.0.0.0";
const LOCAL_IP = process.env.LOCAL_IP || "192.168.0.8";

// ======================================================
// MIDDLEWARE
// ======================================================

app.use(
    cors({
        origin: "*",
        methods: ["GET", "POST", "PUT", "DELETE"],
        allowedHeaders: ["Content-Type", "Authorization"],
    })
);

app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// ======================================================
// LM STUDIO
// ======================================================

const LM_STUDIO_URL =
    process.env.LM_STUDIO_URL ||
    "http://127.0.0.1:1234";

const AI_MODEL =
    process.env.AI_MODEL ||
    "qwen2.5-vl-3b-instruct";

const AI_VISION_MODEL =
    process.env.AI_VISION_MODEL ||
    "qwen2.5-vl-3b-instruct";

// ======================================================
// MYSQL
// ======================================================

const db = mysql.createPool({
    host: process.env.DB_HOST,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    port: Number(process.env.DB_PORT) || 3306,

    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0,
});

// ======================================================
// UPLOADS
// ======================================================

const uploadsFolder = path.join(
    __dirname,
    "uploads"
);

if (!fs.existsSync(uploadsFolder)) {
    fs.mkdirSync(uploadsFolder, {
        recursive: true,
    });
}

app.use(
    "/uploads",
    express.static(uploadsFolder)
);

// ======================================================
// MULTER
// ======================================================

const storage = multer.diskStorage({
    destination: (req, file, cb) => {
        cb(null, uploadsFolder);
    },

    filename: (req, file, cb) => {
        const extension =
            path.extname(file.originalname) ||
            ".jpg";

        const filename =
            `report_${Date.now()}_${Math.round(
                Math.random() * 1000000000
            )}${extension.toLowerCase()}`;

        cb(null, filename);
    },
});

const upload = multer({
    storage,

    limits: {
        fileSize: 10 * 1024 * 1024,
    },

    fileFilter: (req, file, cb) => {
        if (
            file.mimetype &&
            file.mimetype.startsWith("image/")
        ) {
            cb(null, true);
        } else {
            cb(
                new Error(
                    "Only image files are allowed."
                )
            );
        }
    },
});

// ======================================================
// HOME
// ======================================================

app.get("/", (req, res) => {
    res.json({
        success: true,
        message:
            "CivicAI Backend is Working!",
    });
});

// ======================================================
// API TEST
// ======================================================

app.get("/api/test", (req, res) => {
    res.json({
        success: true,
        message:
            "CivicAI API is working successfully",
    });
});

// ======================================================
// DATABASE TEST
// ======================================================

app.get("/api/db-test", async (req, res) => {
    try {
        const [rows] = await db.query(
            "SELECT 1 AS result"
        );

        res.json({
            success: true,
            message:
                "MySQL connected successfully!",
            data: rows,
        });
    } catch (error) {
        console.error(
            "❌ MySQL Error:",
            error.message
        );

        res.status(500).json({
            success: false,
            message:
                "MySQL connection failed.",
            error: error.message,
        });
    }
});

// ======================================================
// AI TEST
// ======================================================

app.get("/api/ai/test", async (req, res) => {
    try {
        const response = await fetch(
            `${LM_STUDIO_URL}/v1/models`
        );

        if (!response.ok) {
            throw new Error(
                `LM Studio returned HTTP ${response.status}`
            );
        }

        const data =
            await response.json();

        res.json({
            success: true,
            message:
                "LM Studio connected successfully!",
            models: data.data || [],
        });
    } catch (error) {
        console.error(
            "❌ LM Studio Error:",
            error.message
        );

        res.status(500).json({
            success: false,
            message:
                "Unable to connect to LM Studio.",
            error: error.message,
        });
    }
});

// ======================================================
// AI HELPERS
// ======================================================

function cleanAIResponse(text) {
    if (!text) return "";

    return String(text)
        .replace(
            /<think>[\s\S]*?<\/think>/gi,
            ""
        )
        .replace(/```json/gi, "")
        .replace(/```/g, "")
        .trim();
}

function extractJsonObject(text) {
    const cleaned =
        cleanAIResponse(text);

    if (!cleaned) return null;

    try {
        return JSON.parse(cleaned);
    } catch {}

    const start =
        cleaned.indexOf("{");

    if (start === -1) {
        return null;
    }

    let depth = 0;
    let inString = false;
    let escaped = false;

    for (
        let i = start;
        i < cleaned.length;
        i++
    ) {
        const ch = cleaned[i];

        if (escaped) {
            escaped = false;
            continue;
        }

        if (ch === "\\") {
            escaped = true;
            continue;
        }

        if (ch === '"') {
            inString = !inString;
            continue;
        }

        if (inString) {
            continue;
        }

        if (ch === "{") {
            depth++;
        }

        if (ch === "}") {
            depth--;

            if (depth === 0) {
                try {
                    return JSON.parse(
                        cleaned.slice(
                            start,
                            i + 1
                        )
                    );
                } catch {
                    return null;
                }
            }
        }
    }

    return null;
}

function extractAIValue(text, key) {
    if (!text) return null;

    const match =
        String(text).match(
            new RegExp(
                `"${key}"\\s*:\\s*"([^"\\r\\n]*)`,
                "i"
            )
        );

    return match
        ? match[1].trim()
        : null;
}

function normalizeVerification(value) {
    const v =
        String(value || "")
            .trim()
            .toUpperCase()
            .replace(/[ -]+/g, "_");

    if (v === "LIKELY_REAL") {
        return "LIKELY_REAL";
    }

    if (v === "SUSPICIOUS") {
        return "SUSPICIOUS";
    }

    if (v === "REVIEW_REQUIRED") {
        return "REVIEW_REQUIRED";
    }

    if (
        v ===
        "INSUFFICIENT_EVIDENCE"
    ) {
        return "INSUFFICIENT_EVIDENCE";
    }

    return "REVIEW_REQUIRED";
}

function fallbackConfidence(
    verification
) {
    switch (verification) {
        case "LIKELY_REAL":
            return 90;

        case "REVIEW_REQUIRED":
            return 60;

        case "SUSPICIOUS":
            return 25;

        case "INSUFFICIENT_EVIDENCE":
            return 30;

        default:
            return 50;
    }
}

function normalizeCategory(category) {
    if (!category) {
        return "Other";
    }

    const value =
        String(category).trim();

    const lower =
        value.toLowerCase();

    if (
        lower === "road" ||
        lower === "roads"
    ) {
        return "Roads";
    }

    if (
        lower === "garbage" ||
        lower === "waste"
    ) {
        return "Sanitation";
    }

    if (
        lower === "street light" ||
        lower === "street lights"
    ) {
        return "Electricity";
    }

    return value;
}

function inferDepartment(
    department,
    category,
    issue
) {
    const text =
        `${department || ""} ${
            category || ""
        } ${issue || ""}`.toLowerCase();

    if (
        /pothole|road|street|footpath/.test(
            text
        )
    ) {
        return "Roads";
    }

    if (
        /garbage|waste|trash|sanitation/.test(
            text
        )
    ) {
        return "Sanitation";
    }

    if (
        /water|pipe|leak/.test(text)
    ) {
        return "Water";
    }

    if (
        /electric|street light|light pole|lamp/.test(
            text
        )
    ) {
        return "Electricity";
    }

    if (
        /drain|sewer|sewage/.test(text)
    ) {
        return "Drainage";
    }

    if (
        /traffic|signal/.test(text)
    ) {
        return "Traffic";
    }

    if (
        /construction|building|public work/.test(
            text
        )
    ) {
        return "Public Works";
    }

    if (
        /tree|pollution|environment/.test(
            text
        )
    ) {
        return "Environment";
    }

    return department || "Other";
}

async function askAI(
    prompt,
    maxTokens = 500
) {
    const response =
        await fetch(
            `${LM_STUDIO_URL}/v1/chat/completions`,
            {
                method: "POST",

                headers: {
                    "Content-Type":
                        "application/json",
                },

                body: JSON.stringify({
                    model: AI_MODEL,

                    messages: [
                        {
                            role: "user",
                            content: prompt,
                        },
                    ],

                    temperature: 0.1,

                    max_tokens:
                        maxTokens,

                    stream: false,
                }),
            }
        );

    const responseText =
        await response.text();

    if (!response.ok) {
        throw new Error(
            `LM Studio error: ${responseText}`
        );
    }

    let data;

    try {
        data =
            JSON.parse(
                responseText
            );
    } catch {
        throw new Error(
            "LM Studio returned invalid JSON."
        );
    }

    const content =
        data?.choices?.[0]?.message
            ?.content;

    if (!content) {
        throw new Error(
            "AI returned an empty response."
        );
    }

    return cleanAIResponse(
        content
    );
}

async function analyzeImageWithAI(
    imagePath,
    prompt,
    maxTokens = 300
) {
    const compressedBuffer =
        await sharp(imagePath)
            .resize({
                width: 640,
                height: 640,
                fit: "inside",
                withoutEnlargement:
                    true,
            })
            .jpeg({
                quality: 55,
                mozjpeg: true,
            })
            .toBuffer();

    const base64Image =
        compressedBuffer.toString(
            "base64"
        );

    const response =
        await fetch(
            `${LM_STUDIO_URL}/v1/chat/completions`,
            {
                method: "POST",

                headers: {
                    "Content-Type":
                        "application/json",
                },

                body: JSON.stringify({
                    model:
                        AI_VISION_MODEL,

                    messages: [
                        {
                            role: "user",

                            content: [
                                {
                                    type: "text",
                                    text: prompt,
                                },

                                {
                                    type: "image_url",

                                    image_url: {
                                        url:
                                            `data:image/jpeg;base64,${base64Image}`,
                                    },
                                },
                            ],
                        },
                    ],

                    temperature: 0.1,

                    max_tokens:
                        maxTokens,

                    stream: false,
                }),
            }
        );

    const responseText =
        await response.text();

    if (!response.ok) {
        throw new Error(
            `Vision AI error: ${responseText}`
        );
    }

    let data;

    try {
        data =
            JSON.parse(
                responseText
            );
    } catch {
        throw new Error(
            "Vision AI returned invalid JSON."
        );
    }

    const content =
        data?.choices?.[0]?.message
            ?.content;

    if (!content) {
        throw new Error(
            "Vision AI returned an empty response."
        );
    }

    return cleanAIResponse(
        content
    );
}

// ======================================================
// AI CHATBOT
// ======================================================

app.post(
    "/api/ai/chat",
    async (req, res) => {
        try {
            const {
                message,
            } = req.body;

            if (
                !message ||
                typeof message !==
                    "string" ||
                !message.trim()
            ) {
                return res
                    .status(400)
                    .json({
                        success: false,
                        message:
                            "Message is required.",
                    });
            }

            const prompt = `
You are CivicAI, a helpful civic services assistant.

Help citizens with:

- Roads
- Potholes
- Garbage
- Water supply
- Electricity
- Drainage
- Street lights
- Public cleanliness
- Civic complaints
- Reporting civic problems

Give short, clear and practical answers.

Do not invent government contact numbers.

If the user asks about an emergency,
advise them to contact the appropriate
local emergency service.

User message:

${message.trim()}

/no_think
            `.trim();

            const reply =
                await askAI(
                    prompt,
                    200
                );

            res.json({
                success: true,
                reply,
            });
        } catch (error) {
            console.error(
                "❌ AI Chat Error:",
                error.message
            );

            res.status(500).json({
                success: false,
                message:
                    "AI service is currently unavailable.",
                error:
                    error.message,
            });
        }
    }
);

// ======================================================
// AI DESCRIPTION SUGGESTION
// ======================================================

app.post(
    "/api/ai/suggest-description",
    async (req, res) => {
        try {
            const {
                title,
                category,
                location,
            } = req.body;

            const cleanTitle =
                typeof title ===
                "string"
                    ? title.trim()
                    : "";

            const cleanCategory =
                typeof category ===
                "string"
                    ? category.trim()
                    : "";

            const cleanLocation =
                typeof location ===
                "string"
                    ? location.trim()
                    : "";

            if (!cleanTitle) {
                return res
                    .status(400)
                    .json({
                        success: false,
                        message:
                            "Title is required.",
                    });
            }

            const prompt = `
You are CivicAI.

Create a short civic complaint description.

Issue title:
${cleanTitle}

Category:
${
    cleanCategory ||
    "Not specified"
}

Location:
${
    cleanLocation ||
    "Not specified"
}

Write exactly 2 short sentences.

Mention:
1. What the problem is.
2. Where it is and why it needs attention.

Do not invent facts.
Do not give advice.
Do not use bullet points.

Return ONLY the description.

/no_think
            `.trim();

            const description =
                await askAI(
                    prompt,
                    100
                );

            res.json({
                success: true,
                description,
            });
        } catch (error) {
            console.error(
                "❌ AI Description Error:",
                error.message
            );

            res.status(500).json({
                success: false,
                message:
                    "Unable to generate AI description.",
                error:
                    error.message,
            });
        }
    }
);

// ======================================================
// AI REPORT CLASSIFICATION
// ======================================================

app.post(
    "/api/ai/classify-report",
    async (req, res) => {
        try {
            const {
                title,
                description,
                location,
                category,
            } = req.body;

            if (
                !title ||
                !description
            ) {
                return res
                    .status(400)
                    .json({
                        success: false,
                        message:
                            "Title and description are required.",
                    });
            }

            const prompt = `
You are the AI classification system for CivicAI.

Analyze this citizen civic complaint.

TITLE:
${title}

DESCRIPTION:
${description}

LOCATION:
${
    location ||
    "Not provided"
}

USER CATEGORY:
${
    category ||
    "Not provided"
}

Allowed departments:

Roads
Sanitation
Water Supply
Electricity
Drainage
Street Lights
Public Health
Traffic
Municipal Corporation
Other

Choose a priority:

Low
Medium
High
Critical

Return ONLY valid JSON.

Example:

{
  "department": "Roads",
  "priority": "High",
  "category": "Pothole",
  "confidence": 95,
  "summary": "Large pothole reported on the road."
}

/no_think
            `.trim();

            const result =
                await askAI(
                    prompt,
                    200
                );

            let parsed;

            try {
                parsed =
                    JSON.parse(
                        result
                    );
            } catch {
                const jsonMatch =
                    result.match(
                        /\{[\s\S]*\}/
                    );

                if (!jsonMatch) {
                    throw new Error(
                        "AI did not return valid JSON."
                    );
                }

                parsed =
                    JSON.parse(
                        jsonMatch[0]
                    );
            }

            const allowedDepartments =
                [
                    "Roads",
                    "Sanitation",
                    "Water Supply",
                    "Electricity",
                    "Drainage",
                    "Street Lights",
                    "Public Health",
                    "Traffic",
                    "Municipal Corporation",
                    "Other",
                ];

            const allowedPriority =
                [
                    "Low",
                    "Medium",
                    "High",
                    "Critical",
                ];

            if (
                !allowedDepartments.includes(
                    parsed.department
                )
            ) {
                parsed.department =
                    "Other";
            }

            if (
                !allowedPriority.includes(
                    parsed.priority
                )
            ) {
                parsed.priority =
                    "Medium";
            }

            parsed.confidence =
                Number(
                    parsed.confidence
                ) || 0;

            res.json({
                success: true,

                classification: {
                    department:
                        parsed.department,

                    priority:
                        parsed.priority,

                    category:
                        parsed.category ||
                        category ||
                        "Other",

                    confidence:
                        parsed.confidence,

                    summary:
                        parsed.summary ||
                        description,
                },
            });
        } catch (error) {
            console.error(
                "❌ AI Classification Error:",
                error.message
            );

            res.status(500).json({
                success: false,
                message:
                    "AI classification failed.",
                error:
                    error.message,
            });
        }
    }
);

// ======================================================
// REGISTER
// ======================================================

app.post(
    "/api/register",
    async (req, res) => {
        try {
            const {
                name,
                email,
                password,
            } = req.body;

            const cleanName =
                typeof name ===
                "string"
                    ? name.trim()
                    : "";

            const cleanEmail =
                typeof email ===
                "string"
                    ? email
                          .trim()
                          .toLowerCase()
                    : "";

            if (
                !cleanName ||
                !cleanEmail ||
                !password
            ) {
                return res
                    .status(400)
                    .json({
                        success: false,
                        message:
                            "All fields are required.",
                    });
            }

            const [
                existingUsers,
            ] = await db.query(
                `
                SELECT id
                FROM users
                WHERE email = ?
                `,
                [cleanEmail]
            );

            if (
                existingUsers.length >
                0
            ) {
                return res
                    .status(409)
                    .json({
                        success: false,
                        message:
                            "Email already registered.",
                    });
            }

            const [result] =
                await db.query(
                    `
                    INSERT INTO users
                    (name, email, password, role)
                    VALUES (?, ?, ?, 'citizen')
                    `,
                    [
                        cleanName,
                        cleanEmail,
                        password,
                    ]
                );

            res.status(201).json({
                success: true,
                message:
                    "Registration successful!",
                userId:
                    result.insertId,
            });
        } catch (error) {
            console.error(
                "❌ Registration Error:",
                error.message
            );

            res.status(500).json({
                success: false,
                message:
                    "Registration failed.",
                error:
                    error.message,
            });
        }
    }
);

// ======================================================
// LOGIN
// ======================================================

app.post(
    "/api/login",
    async (req, res) => {
        try {
            const {
                email,
                password,
            } = req.body;

            const cleanEmail =
                typeof email ===
                "string"
                    ? email
                          .trim()
                          .toLowerCase()
                    : "";

            if (
                !cleanEmail ||
                !password
            ) {
                return res
                    .status(400)
                    .json({
                        success: false,
                        message:
                            "Email and password are required.",
                    });
            }

            const [users] =
                await db.query(
                    `
                    SELECT
                        id,
                        name,
                        email,
                        password,
                        role
                    FROM users
                    WHERE email = ?
                    `,
                    [cleanEmail]
                );

            if (
                users.length === 0
            ) {
                return res
                    .status(401)
                    .json({
                        success: false,
                        message:
                            "Invalid email or password.",
                    });
            }

            const user =
                users[0];

            if (
                user.password !==
                password
            ) {
                return res
                    .status(401)
                    .json({
                        success: false,
                        message:
                            "Invalid email or password.",
                    });
            }

            res.json({
                success: true,
                message:
                    "Login successful!",

                user: {
                    id: user.id,
                    name: user.name,
                    email: user.email,
                    role: user.role,
                },
            });
        } catch (error) {
            console.error(
                "❌ Login Error:",
                error.message
            );

            res.status(500).json({
                success: false,
                message:
                    "Login failed.",
                error:
                    error.message,
            });
        }
    }
);

// ======================================================
// GET USER PROFILE
// ======================================================

app.get(
    "/api/users/:id",
    async (req, res) => {
        try {
            const userId =
                Number(
                    req.params.id
                );

            if (
                !Number.isInteger(
                    userId
                ) ||
                userId <= 0
            ) {
                return res
                    .status(400)
                    .json({
                        success: false,
                        message:
                            "Invalid user ID.",
                    });
            }

            const [users] =
                await db.query(
                    `
                    SELECT
                        id,
                        name,
                        email,
                        phone,
                        role
                    FROM users
                    WHERE id = ?
                    `,
                    [userId]
                );

            if (
                users.length === 0
            ) {
                return res
                    .status(404)
                    .json({
                        success: false,
                        message:
                            "User not found.",
                    });
            }

            const user =
                users[0];

            res.json({
                success: true,

                user: {
                    id: user.id,
                    name: user.name,
                    email: user.email,
                    phone:
                        user.phone || "",
                    role:
                        user.role ||
                        "citizen",
                },
            });
        } catch (error) {
            console.error(
                "❌ Get Profile Error:",
                error.message
            );

            res.status(500).json({
                success: false,
                message:
                    "Failed to fetch profile.",
                error:
                    error.message,
            });
        }
    }
);

// ======================================================
// UPDATE USER PROFILE
// ======================================================

app.put(
    "/api/users/:id",
    async (req, res) => {
        try {
            const userId =
                Number(
                    req.params.id
                );

            if (
                !Number.isInteger(
                    userId
                ) ||
                userId <= 0
            ) {
                return res
                    .status(400)
                    .json({
                        success: false,
                        message:
                            "Invalid user ID.",
                    });
            }

            const {
                name,
                email,
                phone,
            } = req.body;

            const cleanName =
                typeof name ===
                "string"
                    ? name.trim()
                    : "";

            const cleanEmail =
                typeof email ===
                "string"
                    ? email
                          .trim()
                          .toLowerCase()
                    : "";

            const cleanPhone =
                typeof phone ===
                "string"
                    ? phone.trim()
                    : "";

            if (!cleanName) {
                return res
                    .status(400)
                    .json({
                        success: false,
                        message:
                            "Name is required.",
                    });
            }

            if (!cleanEmail) {
                return res
                    .status(400)
                    .json({
                        success: false,
                        message:
                            "Email is required.",
                    });
            }

            const emailRegex =
                /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

            if (
                !emailRegex.test(
                    cleanEmail
                )
            ) {
                return res
                    .status(400)
                    .json({
                        success: false,
                        message:
                            "Invalid email address.",
                    });
            }

            const [
                existingUser,
            ] = await db.query(
                `
                SELECT id
                FROM users
                WHERE id = ?
                `,
                [userId]
            );

            if (
                existingUser.length ===
                0
            ) {
                return res
                    .status(404)
                    .json({
                        success: false,
                        message:
                            "User not found.",
                    });
            }

            const [
                emailUsers,
            ] = await db.query(
                `
                SELECT id
                FROM users
                WHERE email = ?
                AND id != ?
                `,
                [
                    cleanEmail,
                    userId,
                ]
            );

            if (
                emailUsers.length > 0
            ) {
                return res
                    .status(409)
                    .json({
                        success: false,
                        message:
                            "This email is already used by another account.",
                    });
            }

            await db.query(
                `
                UPDATE users
                SET
                    name = ?,
                    email = ?,
                    phone = ?
                WHERE id = ?
                `,
                [
                    cleanName,
                    cleanEmail,
                    cleanPhone,
                    userId,
                ]
            );

            const [users] =
                await db.query(
                    `
                    SELECT
                        id,
                        name,
                        email,
                        phone,
                        role
                    FROM users
                    WHERE id = ?
                    `,
                    [userId]
                );

            res.json({
                success: true,
                message:
                    "Profile updated successfully.",
                user: users[0],
            });
        } catch (error) {
            console.error(
                "❌ Update Profile Error:",
                error.message
            );

            res.status(500).json({
                success: false,
                message:
                    "Failed to update profile.",
                error:
                    error.message,
            });
        }
    }
);

// ======================================================
// CREATE REPORT
// ======================================================

app.post(
    "/api/reports",
    upload.single("image"),
    async (req, res) => {
        try {
            console.log("");
            console.log(
                "======================================"
            );
            console.log(
                "📥 NEW CIVIC REPORT"
            );
            console.log(
                "======================================"
            );

            const {
                user_id,
                title,
                description,
                location,
                category,
                latitude,
                longitude,
            } = req.body;

            const reportUserId =
                Number(user_id);

            if (
                !Number.isInteger(
                    reportUserId
                ) ||
                reportUserId <= 0
            ) {
                return res
                    .status(400)
                    .json({
                        success: false,
                        message:
                            "Valid user ID is required.",
                    });
            }

            const cleanTitle =
                typeof title ===
                "string"
                    ? title.trim()
                    : "";

            const cleanDescription =
                typeof description ===
                "string"
                    ? description.trim()
                    : "";

            const cleanLocation =
                typeof location ===
                "string"
                    ? location.trim()
                    : "";

            const cleanCategory =
                typeof category ===
                "string"
                    ? category.trim()
                    : "";

            if (
                !cleanTitle ||
                !cleanDescription ||
                !cleanLocation ||
                !cleanCategory
            ) {
                return res
                    .status(400)
                    .json({
                        success: false,
                        message:
                            "Title, description, location and category are required.",
                    });
            }

            // --------------------------------------------------
            // CHECK USER
            // --------------------------------------------------

            const [userRows] =
                await db.query(
                    `
                    SELECT id
                    FROM users
                    WHERE id = ?
                    `,
                    [reportUserId]
                );

            if (
                userRows.length ===
                0
            ) {
                return res
                    .status(400)
                    .json({
                        success: false,
                        message:
                            "User does not exist.",
                    });
            }

            // --------------------------------------------------
            // IMAGE
            // --------------------------------------------------

            let imageUrl = null;

            if (req.file) {
                imageUrl =
                    `http://${LOCAL_IP}:${PORT}/uploads/${req.file.filename}`;
            }

            // --------------------------------------------------
            // GPS
            // --------------------------------------------------

            let reportLatitude =
                null;

            let reportLongitude =
                null;

            if (
                latitude !==
                    undefined &&
                latitude !== null &&
                latitude !== ""
            ) {
                const value =
                    Number(
                        latitude
                    );

                if (
                    !Number.isNaN(
                        value
                    ) &&
                    value >= -90 &&
                    value <= 90
                ) {
                    reportLatitude =
                        value;
                }
            }

            if (
                longitude !==
                    undefined &&
                longitude !== null &&
                longitude !== ""
            ) {
                const value =
                    Number(
                        longitude
                    );

                if (
                    !Number.isNaN(
                        value
                    ) &&
                    value >= -180 &&
                    value <= 180
                ) {
                    reportLongitude =
                        value;
                }
            }

            // --------------------------------------------------
            // DEFAULT VALUES
            // --------------------------------------------------

            let department =
                "Other";

            let priority =
                "Medium";

            let reportCategory =
                cleanCategory;

            let aiConfidence =
                0;

            let aiSummary =
                cleanDescription;

            // --------------------------------------------------
            // AI CLASSIFICATION
            // --------------------------------------------------

            try {
                console.log(
                    "🤖 AI analyzing report..."
                );

                const prompt = `
You are the AI classification system for CivicAI.

Analyze this civic complaint.

TITLE:
${cleanTitle}

DESCRIPTION:
${cleanDescription}

LOCATION:
${cleanLocation}

USER CATEGORY:
${cleanCategory}

Allowed departments:

Roads
Sanitation
Water Supply
Electricity
Drainage
Street Lights
Public Health
Traffic
Municipal Corporation
Other

Allowed priorities:

Low
Medium
High
Critical

Return ONLY JSON:

{
  "department": "Roads",
  "priority": "High",
  "category": "Pothole",
  "confidence": 95,
  "summary": "Large pothole reported on the road."
}

/no_think
                `.trim();

                const aiResult =
                    await askAI(
                        prompt,
                        200
                    );

                let parsed = null;

                try {
                    parsed =
                        JSON.parse(
                            aiResult
                        );
                } catch {
                    const match =
                        aiResult.match(
                            /\{[\s\S]*\}/
                        );

                    if (match) {
                        parsed =
                            JSON.parse(
                                match[0]
                            );
                    }
                }

                if (parsed) {
                    const allowedDepartments =
                        [
                            "Roads",
                            "Sanitation",
                            "Water Supply",
                            "Electricity",
                            "Drainage",
                            "Street Lights",
                            "Public Health",
                            "Traffic",
                            "Municipal Corporation",
                            "Other",
                        ];

                    const allowedPriorities =
                        [
                            "Low",
                            "Medium",
                            "High",
                            "Critical",
                        ];

                    if (
                        allowedDepartments.includes(
                            parsed.department
                        )
                    ) {
                        department =
                            parsed.department;
                    }

                    if (
                        allowedPriorities.includes(
                            parsed.priority
                        )
                    ) {
                        priority =
                            parsed.priority;
                    }

                    if (
                        parsed.category
                    ) {
                        reportCategory =
                            String(
                                parsed.category
                            );
                    }

                    if (
                        parsed.confidence !==
                        undefined
                    ) {
                        aiConfidence =
                            Number(
                                parsed.confidence
                            ) || 0;
                    }

                    if (
                        parsed.summary
                    ) {
                        aiSummary =
                            String(
                                parsed.summary
                            );
                    }
                }

                console.log(
                    "🤖 Department:",
                    department
                );

                console.log(
                    "🔥 Priority:",
                    priority
                );

                console.log(
                    "🏷️ Category:",
                    reportCategory
                );

                console.log(
                    "🎯 Confidence:",
                    aiConfidence
                );
            } catch (aiError) {
                console.error(
                    "⚠️ AI classification failed:",
                    aiError.message
                );

                console.log(
                    "Using default values."
                );
            }

            // --------------------------------------------------
            // INSERT REPORT
            // --------------------------------------------------

            const [result] =
                await db.query(
                    `
                    INSERT INTO reports
                    (
                        user_id,
                        title,
                        category,
                        department,
                        priority,
                        ai_summary,
                        ai_confidence,
                        description,
                        location,
                        status,
                        latitude,
                        longitude,
                        image_url
                    )
                    VALUES
                    (
                        ?, ?, ?, ?, ?, ?, 
                        ?, ?, ?, 'Pending',
                        ?, ?, ?
                    )
                    `,
                    [
                        reportUserId,
                        cleanTitle,
                        reportCategory,
                        department,
                        priority,
                        aiSummary,
                        aiConfidence,
                        cleanDescription,
                        cleanLocation,
                        reportLatitude,
                        reportLongitude,
                        imageUrl,
                    ]
                );

            console.log(
                "✅ Report created:",
                result.insertId
            );

            res.status(201).json({
                success: true,

                message:
                    "Report submitted successfully!",

                reportId:
                    result.insertId,

                imageUrl,

                category:
                    reportCategory,

                department,

                priority,

                aiConfidence,

                aiSummary,

                latitude:
                    reportLatitude,

                longitude:
                    reportLongitude,
            });
        } catch (error) {
            console.error(
                "❌ Report Error:",
                error
            );

            res.status(500).json({
                success: false,
                message:
                    "Failed to submit report.",
                error:
                    error.message,
            });
        }
    }
);

// ======================================================
// GET ALL REPORTS
// ======================================================

app.get(
    "/api/reports",
    async (req, res) => {
        try {
            const [reports] =
                await db.query(
                    `
                    SELECT
                        r.id,
                        r.user_id,

                        r.title,
                        r.category,
                        r.department,
                        r.priority,
                        r.severity,

                        r.ai_summary,
                        r.ai_confidence,

                        r.duplicate_flag,
                        r.ai_analyzed,

                        r.admin_remark,
                        r.assigned_at,
                        r.resolved_at,

                        r.description,
                        r.location,
                        r.status,
                        r.created_at,

                        r.latitude,
                        r.longitude,
                        r.image_url,

                        u.name AS user_name,
                        u.email AS user_email

                    FROM reports r

                    LEFT JOIN users u
                    ON r.user_id = u.id

                    ORDER BY
                        r.created_at DESC
                    `
                );

            res.json({
                success: true,
                count:
                    reports.length,
                reports,
            });
        } catch (error) {
            console.error(
                "❌ Get Reports Error:",
                error.message
            );

            res.status(500).json({
                success: false,
                message:
                    "Failed to fetch reports.",
                error:
                    error.message,
            });
        }
    }
);

// ======================================================
// GET MY REPORTS
// ======================================================

app.get(
    "/api/reports/user/:userId",
    async (req, res) => {
        try {
            const userId =
                Number(
                    req.params.userId
                );

            console.log("");
            console.log(
                "======================================"
            );
            console.log(
                "📊 DASHBOARD REPORT FETCH"
            );
            console.log(
                "User ID:",
                userId
            );
            console.log(
                "======================================"
            );

            if (
                !Number.isInteger(
                    userId
                ) ||
                userId <= 0
            ) {
                return res
                    .status(400)
                    .json({
                        success: false,
                        message:
                            "Invalid user ID.",
                    });
            }

            const [reports] =
                await db.query(
                    `
                    SELECT
                        id,
                        user_id,

                        title,
                        category,
                        department,
                        priority,
                        severity,

                        ai_summary,
                        ai_confidence,

                        duplicate_flag,
                        ai_analyzed,

                        admin_remark,
                        assigned_at,
                        resolved_at,

                        description,
                        location,
                        status,
                        created_at,

                        latitude,
                        longitude,
                        image_url

                    FROM reports

                    WHERE user_id = ?

                    ORDER BY
                        created_at DESC
                    `,
                    [userId]
                );

            console.log(
                `✅ ${reports.length} reports found for user ${userId}`
            );

            res.json({
                success: true,
                userId,
                count:
                    reports.length,
                reports,
            });
        } catch (error) {
            console.error(
                "❌ My Reports Error:",
                error.message
            );

            res.status(500).json({
                success: false,
                message:
                    "Failed to fetch your reports.",
                error:
                    error.message,
            });
        }
    }
);

// ======================================================
// GET SINGLE REPORT
// ======================================================

app.get(
    "/api/reports/:id",
    async (req, res) => {
        try {
            const reportId =
                Number(
                    req.params.id
                );

            if (
                !Number.isInteger(
                    reportId
                ) ||
                reportId <= 0
            ) {
                return res
                    .status(400)
                    .json({
                        success: false,
                        message:
                            "Invalid report ID.",
                    });
            }

            const [reports] =
                await db.query(
                    `
                    SELECT
                        r.*,
                        u.name AS user_name,
                        u.email AS user_email
                    FROM reports r
                    LEFT JOIN users u
                    ON r.user_id = u.id
                    WHERE r.id = ?
                    `,
                    [reportId]
                );

            if (
                reports.length === 0
            ) {
                return res
                    .status(404)
                    .json({
                        success: false,
                        message:
                            "Report not found.",
                    });
            }

            res.json({
                success: true,
                report:
                    reports[0],
            });
        } catch (error) {
            console.error(
                "❌ Get Report Error:",
                error.message
            );

            res.status(500).json({
                success: false,
                message:
                    "Failed to fetch report.",
                error:
                    error.message,
            });
        }
    }
);

// ======================================================
// ADMIN - GET ALL REPORTS
// ======================================================

app.get(
    "/api/admin/reports",
    async (req, res) => {
        try {
            const [reports] =
                await db.query(
                    `
                    SELECT
                        r.id,
                        r.user_id,

                        u.name AS citizen_name,
                        u.email AS citizen_email,

                        r.title,
                        r.category,
                        r.description,
                        r.location,

                        r.status,
                        r.department,
                        r.priority,

                        r.severity,

                        r.ai_summary,
                        r.ai_confidence,

                        r.duplicate_flag,
                        r.ai_analyzed,

                        r.admin_remark,
                        r.assigned_at,
                        r.resolved_at,

                        r.latitude,
                        r.longitude,
                        r.image_url,
                        r.created_at

                    FROM reports r

                    LEFT JOIN users u
                    ON r.user_id = u.id

                    ORDER BY
                        CASE r.priority
                            WHEN 'Critical' THEN 1
                            WHEN 'High' THEN 2
                            WHEN 'Medium' THEN 3
                            WHEN 'Low' THEN 4
                            ELSE 5
                        END,

                        r.created_at DESC
                    `
                );

            res.json({
                success: true,
                count:
                    reports.length,
                reports,
            });
        } catch (error) {
            console.error(
                "❌ Admin Reports Error:",
                error.message
            );

            res.status(500).json({
                success: false,
                message:
                    "Failed to fetch admin reports.",
                error:
                    error.message,
            });
        }
    }
);

// ======================================================
// ADMIN - FILTER BY DEPARTMENT
// ======================================================

app.get(
    "/api/admin/reports/department/:department",
    async (req, res) => {
        try {
            const department =
                req.params.department;

            const [reports] =
                await db.query(
                    `
                    SELECT
                        r.*,

                        u.name AS citizen_name,
                        u.email AS citizen_email

                    FROM reports r

                    LEFT JOIN users u
                    ON r.user_id = u.id

                    WHERE r.department = ?

                    ORDER BY
                        CASE r.priority
                            WHEN 'Critical' THEN 1
                            WHEN 'High' THEN 2
                            WHEN 'Medium' THEN 3
                            WHEN 'Low' THEN 4
                            ELSE 5
                        END,

                        r.created_at DESC
                    `,
                    [department]
                );

            res.json({
                success: true,
                department,
                count:
                    reports.length,
                reports,
            });
        } catch (error) {
            console.error(
                "❌ Department Filter Error:",
                error.message
            );

            res.status(500).json({
                success: false,
                message:
                    "Failed to filter reports.",
                error:
                    error.message,
            });
        }
    }
);

// ======================================================
// ADMIN - FILTER BY STATUS
// ======================================================

app.get(
    "/api/admin/reports/status/:status",
    async (req, res) => {
        try {
            const status =
                req.params.status;

            const [reports] =
                await db.query(
                    `
                    SELECT
                        r.*,

                        u.name AS citizen_name,
                        u.email AS citizen_email

                    FROM reports r

                    LEFT JOIN users u
                    ON r.user_id = u.id

                    WHERE r.status = ?

                    ORDER BY
                        r.created_at DESC
                    `,
                    [status]
                );

            res.json({
                success: true,
                status,
                count:
                    reports.length,
                reports,
            });
        } catch (error) {
            console.error(
                "❌ Status Filter Error:",
                error.message
            );

            res.status(500).json({
                success: false,
                message:
                    "Failed to filter reports.",
                error:
                    error.message,
            });
        }
    }
);

// ======================================================
// ADMIN - UPDATE REPORT
// ======================================================

app.put(
    "/api/admin/reports/:id",
    async (req, res) => {
        try {
            const reportId =
                Number(
                    req.params.id
                );

            const {
                status,
                department,
                priority,
                admin_remark,
            } = req.body;

            if (
                !Number.isInteger(
                    reportId
                ) ||
                reportId <= 0
            ) {
                return res
                    .status(400)
                    .json({
                        success: false,
                        message:
                            "Invalid report ID.",
                    });
            }

            const allowedStatuses =
                [
                    "Pending",
                    "Assigned",
                    "In Progress",
                    "Resolved",
                    "Rejected",
                ];

            const allowedPriorities =
                [
                    "Low",
                    "Medium",
                    "High",
                    "Critical",
                ];

            if (
                status &&
                !allowedStatuses.includes(
                    status
                )
            ) {
                return res
                    .status(400)
                    .json({
                        success: false,
                        message:
                            "Invalid status.",
                    });
            }

            if (
                priority &&
                !allowedPriorities.includes(
                    priority
                )
            ) {
                return res
                    .status(400)
                    .json({
                        success: false,
                        message:
                            "Invalid priority.",
                    });
            }

            const [
                existingReports,
            ] = await db.query(
                `
                SELECT id
                FROM reports
                WHERE id = ?
                `,
                [reportId]
            );

            if (
                existingReports.length ===
                0
            ) {
                return res
                    .status(404)
                    .json({
                        success: false,
                        message:
                            "Report not found.",
                    });
            }

            await db.query(
                `
                UPDATE reports
                SET

                    status =
                        COALESCE(
                            ?,
                            status
                        ),

                    department =
                        COALESCE(
                            ?,
                            department
                        ),

                    priority =
                        COALESCE(
                            ?,
                            priority
                        ),

                    admin_remark =
                        COALESCE(
                            ?,
                            admin_remark
                        ),

                    assigned_at =
                        CASE
                            WHEN ?
                                = 'Assigned'
                            AND assigned_at
                                IS NULL
                            THEN NOW()
                            ELSE assigned_at
                        END,

                    resolved_at =
                        CASE
                            WHEN ?
                                = 'Resolved'
                            THEN NOW()
                            ELSE resolved_at
                        END

                WHERE id = ?
                `,
                [
                    status || null,
                    department || null,
                    priority || null,
                    admin_remark ||
                        null,

                    status || null,
                    status || null,

                    reportId,
                ]
            );

            const [reports] =
                await db.query(
                    `
                    SELECT *
                    FROM reports
                    WHERE id = ?
                    `,
                    [reportId]
                );

            res.json({
                success: true,
                message:
                    "Report updated successfully.",
                report:
                    reports[0],
            });
        } catch (error) {
            console.error(
                "❌ Admin Update Error:",
                error.message
            );

            res.status(500).json({
                success: false,
                message:
                    "Failed to update report.",
                error:
                    error.message,
            });
        }
    }
);

// ======================================================
// ADMIN DASHBOARD
// ======================================================

app.get(
    "/api/admin/dashboard",
    async (req, res) => {
        try {
            const [
                totalResult,
            ] = await db.query(
                `
                SELECT COUNT(*) AS total
                FROM reports
                `
            );

            const [
                pendingResult,
            ] = await db.query(
                `
                SELECT COUNT(*) AS total
                FROM reports
                WHERE status = 'Pending'
                `
            );

            const [
                progressResult,
            ] = await db.query(
                `
                SELECT COUNT(*) AS total
                FROM reports
                WHERE status = 'In Progress'
                `
            );

            const [
                resolvedResult,
            ] = await db.query(
                `
                SELECT COUNT(*) AS total
                FROM reports
                WHERE status = 'Resolved'
                `
            );

            const [
                criticalResult,
            ] = await db.query(
                `
                SELECT COUNT(*) AS total
                FROM reports
                WHERE priority = 'Critical'
                `
            );

            const [
                departments,
            ] = await db.query(
                `
                SELECT
                    department,
                    COUNT(*) AS total
                FROM reports
                GROUP BY department
                ORDER BY total DESC
                `
            );

            res.json({
                success: true,

                statistics: {
                    total:
                        totalResult[0]
                            .total,

                    pending:
                        pendingResult[0]
                            .total,

                    inProgress:
                        progressResult[0]
                            .total,

                    resolved:
                        resolvedResult[0]
                            .total,

                    critical:
                        criticalResult[0]
                            .total,
                },

                departments,
            });
        } catch (error) {
            console.error(
                "❌ Dashboard Error:",
                error.message
            );

            res.status(500).json({
                success: false,
                message:
                    "Failed to load dashboard.",
                error:
                    error.message,
            });
        }
    }
);

// ======================================================
// AI REPORT VERIFICATION
// ======================================================

app.post(
    "/api/ai/verify-report/:id",
    async (req, res) => {
        try {
            const reportId =
                Number(
                    req.params.id
                );

            if (
                !Number.isInteger(
                    reportId
                ) ||
                reportId <= 0
            ) {
                return res
                    .status(400)
                    .json({
                        success: false,
                        message:
                            "Invalid report ID.",
                    });
            }

            const [reports] =
                await db.query(
                    `
                    SELECT
                        id,
                        title,
                        description,
                        category,
                        department,
                        priority
                    FROM reports
                    WHERE id = ?
                    `,
                    [reportId]
                );

            if (
                reports.length === 0
            ) {
                return res
                    .status(404)
                    .json({
                        success: false,
                        message:
                            "Report not found.",
                    });
            }

            const report =
                reports[0];

            const prompt = `
You are CivicAI report verification AI.

Check whether this civic complaint appears genuine.

Return ONLY JSON.
No markdown.
No explanation outside JSON.

{
  "verification": "LIKELY_REAL",
  "confidence": 90,
  "reason": "short reason"
}

Allowed verification values:

LIKELY_REAL
REVIEW_REQUIRED
SUSPICIOUS

Confidence must be 0-100.

Title:
${report.title || ""}

Description:
${report.description || ""}

Category:
${report.category || ""}

Department:
${report.department || ""}

Priority:
${report.priority || ""}

/no_think
            `.trim();

            const aiResult =
                await askAI(
                    prompt,
                    500
                );

            console.log(
                "\n🤖 Verification AI Raw Result:\n",
                aiResult
            );

            let parsed =
                extractJsonObject(
                    aiResult
                );

            if (!parsed) {
                parsed = {
                    verification:
                        extractAIValue(
                            aiResult,
                            "verification"
                        ),

                    confidence:
                        extractAIValue(
                            aiResult,
                            "confidence"
                        ),

                    reason:
                        extractAIValue(
                            aiResult,
                            "reason"
                        ),
                };
            }

            const verification =
                normalizeVerification(
                    parsed.verification
                );

            let confidence =
                Number(
                    parsed.confidence
                );

            if (
                !Number.isFinite(
                    confidence
                ) ||
                confidence <= 0
            ) {
                confidence =
                    fallbackConfidence(
                        verification
                    );
            }

            confidence =
                Math.max(
                    0,
                    Math.min(
                        100,
                        confidence
                    )
                );

            const reason =
                parsed.reason ||
                "Report reviewed by CivicAI AI.";

            await db.query(
                `
                UPDATE reports
                SET
                    ai_authenticity_score = ?,
                    ai_verification = ?,
                    ai_reason = ?
                WHERE id = ?
                `,
                [
                    confidence,
                    verification,
                    reason,
                    reportId,
                ]
            );

            return res.json({
                success: true,
                reportId,
                verification,
                confidence,
                reason,
            });
        } catch (error) {
            console.error(
                "❌ Report verification error:",
                error
            );

            return res
                .status(500)
                .json({
                    success: false,
                    message:
                        "Report verification failed.",
                    error:
                        error.message,
                });
        }
    }
);

// ======================================================
// AI IMAGE ANALYSIS
// ======================================================

app.post(
    "/api/ai/analyze-image/:id",
    async (req, res) => {
        try {
            const reportId =
                Number(
                    req.params.id
                );

            if (
                !Number.isInteger(
                    reportId
                ) ||
                reportId <= 0
            ) {
                return res
                    .status(400)
                    .json({
                        success: false,
                        message:
                            "Invalid report ID.",
                    });
            }

            const [reports] =
                await db.query(
                    `
                    SELECT
                        id,
                        title,
                        description,
                        category,
                        department,
                        priority,
                        image_url
                    FROM reports
                    WHERE id = ?
                    `,
                    [reportId]
                );

            if (
                reports.length === 0
            ) {
                return res
                    .status(404)
                    .json({
                        success: false,
                        message:
                            "Report not found.",
                    });
            }

            const report =
                reports[0];

            if (
                !report.image_url
            ) {
                return res
                    .status(400)
                    .json({
                        success: false,
                        message:
                            "Report has no image.",
                    });
            }

            const filename =
                path.basename(
                    report.image_url
                );

            const imagePath =
                path.join(
                    uploadsFolder,
                    filename
                );

            if (
                !fs.existsSync(
                    imagePath
                )
            ) {
                return res
                    .status(404)
                    .json({
                        success: false,
                        message:
                            "Report image was not found.",
                    });
            }

            const prompt = `
Analyze this civic issue image.

Only describe what is visibly present.
Do not invent information.

Return ONLY JSON.
No markdown.

{
  "detected_issue": "short visible issue",
  "category": "Roads",
  "department": "Roads",
  "priority": "Medium",
  "confidence": 90,
  "image_verification": "LIKELY_REAL",
  "visual_findings": "short visible findings"
}

Allowed departments:

Roads
Sanitation
Water
Electricity
Drainage
Traffic
Public Works
Environment
Other

Allowed priority:

Low
Medium
High
Critical

Allowed verification:

LIKELY_REAL
REVIEW_REQUIRED
INSUFFICIENT_EVIDENCE

Confidence: 0-100.

Do not leave department empty.
Use Other if uncertain.

Title:
${report.title || ""}

Description:
${report.description || ""}

Category:
${report.category || ""}

Department:
${report.department || ""}

Priority:
${report.priority || ""}

/no_think
            `.trim();

            console.log(
                "\n🖼️ Analyzing image for report:",
                reportId
            );

            const aiResult =
                await analyzeImageWithAI(
                    imagePath,
                    prompt,
                    300
                );

            console.log(
                "🤖 Image AI Raw Result:\n",
                aiResult
            );

            let parsed =
                extractJsonObject(
                    aiResult
                );

            if (!parsed) {
                parsed = {
                    detected_issue:
                        extractAIValue(
                            aiResult,
                            "detected_issue"
                        ),

                    category:
                        extractAIValue(
                            aiResult,
                            "category"
                        ),

                    department:
                        extractAIValue(
                            aiResult,
                            "department"
                        ),

                    priority:
                        extractAIValue(
                            aiResult,
                            "priority"
                        ),

                    confidence:
                        extractAIValue(
                            aiResult,
                            "confidence"
                        ),

                    image_verification:
                        extractAIValue(
                            aiResult,
                            "image_verification"
                        ),

                    visual_findings:
                        extractAIValue(
                            aiResult,
                            "visual_findings"
                        ),
                };
            }

            const detectedIssue =
                parsed.detected_issue ||
                "Civic issue detected from image";

            const category =
                normalizeCategory(
                    parsed.category
                );

            const department =
                inferDepartment(
                    parsed.department,
                    category,
                    detectedIssue
                );

            const allowedPriorities =
                [
                    "Low",
                    "Medium",
                    "High",
                    "Critical",
                ];

            const priority =
                allowedPriorities.includes(
                    parsed.priority
                )
                    ? parsed.priority
                    : "Medium";

            const allowedVerification =
                [
                    "LIKELY_REAL",
                    "REVIEW_REQUIRED",
                    "INSUFFICIENT_EVIDENCE",
                ];

            const imageVerification =
                allowedVerification.includes(
                    parsed.image_verification
                )
                    ? parsed.image_verification
                    : "REVIEW_REQUIRED";

            let confidence =
                Number(
                    parsed.confidence
                );

            if (
                !Number.isFinite(
                    confidence
                ) ||
                confidence <= 0
            ) {
                confidence =
                    fallbackConfidence(
                        imageVerification
                    );
            }

            confidence =
                Math.max(
                    0,
                    Math.min(
                        100,
                        confidence
                    )
                );

            const visualFindings =
                parsed.visual_findings ||
                detectedIssue;

            await db.query(
                `
                UPDATE reports
                SET
                    ai_image_analysis = ?,
                    ai_image_confidence = ?,
                    ai_detected_issue = ?,
                    ai_image_verification = ?,
                    ai_category = ?,
                    ai_department = ?,
                    ai_priority = ?
                WHERE id = ?
                `,
                [
                    visualFindings,
                    confidence,
                    detectedIssue,
                    imageVerification,
                    category,
                    department,
                    priority,
                    reportId,
                ]
            );

            return res.json({
                success: true,
                reportId,

                detected_issue:
                    detectedIssue,

                category,

                department,

                priority,

                confidence,

                image_verification:
                    imageVerification,

                visual_findings:
                    visualFindings,
            });
        } catch (error) {
            console.error(
                "❌ Image analysis error:",
                error
            );

            return res
                .status(500)
                .json({
                    success: false,
                    message:
                        "Image analysis failed.",
                    error:
                        error.message,
                });
        }
    }
);

// ======================================================
// DELETE REPORT
// ======================================================

app.delete(
    "/api/reports/:id",
    async (req, res) => {
        try {
            const reportId =
                Number(
                    req.params.id
                );

            if (
                !Number.isInteger(
                    reportId
                ) ||
                reportId <= 0
            ) {
                return res
                    .status(400)
                    .json({
                        success: false,
                        message:
                            "Invalid report ID.",
                    });
            }

            const [reports] =
                await db.query(
                    `
                    SELECT image_url
                    FROM reports
                    WHERE id = ?
                    `,
                    [reportId]
                );

            if (
                reports.length === 0
            ) {
                return res
                    .status(404)
                    .json({
                        success: false,
                        message:
                            "Report not found.",
                    });
            }

            const imageUrl =
                reports[0]
                    .image_url;

            await db.query(
                `
                DELETE FROM reports
                WHERE id = ?
                `,
                [reportId]
            );

            if (imageUrl) {
                const filename =
                    path.basename(
                        imageUrl
                    );

                const imagePath =
                    path.join(
                        uploadsFolder,
                        filename
                    );

                if (
                    fs.existsSync(
                        imagePath
                    )
                ) {
                    fs.unlinkSync(
                        imagePath
                    );
                }
            }

            res.json({
                success: true,
                message:
                    "Report deleted successfully.",
            });
        } catch (error) {
            console.error(
                "❌ Delete Report Error:",
                error.message
            );

            res.status(500).json({
                success: false,
                message:
                    "Failed to delete report.",
                error:
                    error.message,
            });
        }
    }
);

// ======================================================
// ERROR HANDLER
// ======================================================

app.use(
    (
        error,
        req,
        res,
        next
    ) => {
        console.error(
            "❌ Server Error:",
            error.message
        );

        if (
            error instanceof
            multer.MulterError
        ) {
            return res
                .status(400)
                .json({
                    success: false,
                    message:
                        `Upload error: ${error.message}`,
                });
        }

        res.status(500).json({
            success: false,
            message:
                error.message ||
                "Internal server error.",
        });
    }
);

// ======================================================
// START SERVER
// ======================================================

app.listen(
    PORT,
    HOST,
    () => {
        console.log("");

        console.log(
            "=========================================="
        );

        console.log(
            "🚀 CIVICAI BACKEND STARTED"
        );

        console.log(
            "=========================================="
        );

        console.log(
            `Local:     http://localhost:${PORT}`
        );

        console.log(
            `Network:   http://${LOCAL_IP}:${PORT}`
        );

        console.log(
            `API Test:  http://${LOCAL_IP}:${PORT}/api/test`
        );

        console.log(
            `DB Test:   http://${LOCAL_IP}:${PORT}/api/db-test`
        );

        console.log(
            `AI Test:   http://${LOCAL_IP}:${PORT}/api/ai/test`
        );

        console.log(
            `Reports:   http://${LOCAL_IP}:${PORT}/api/reports`
        );

        console.log(
            `My Reports: http://${LOCAL_IP}:${PORT}/api/reports/user/1`
        );

        console.log(
            `Admin:     http://${LOCAL_IP}:${PORT}/api/admin/reports`
        );

        console.log(
            `Dashboard: http://${LOCAL_IP}:${PORT}/api/admin/dashboard`
        );

        console.log(
            `AI Model:  ${AI_MODEL}`
        );

        console.log(
            "=========================================="
        );

        console.log("");
    }
);