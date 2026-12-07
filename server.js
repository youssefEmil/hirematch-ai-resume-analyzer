
require('dotenv').config();

const express = require('express');
const mongoose = require('mongoose');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const rateLimit = require('express-rate-limit');
const { GoogleGenerativeAI } = require('@google/generative-ai');
const pdfParse = require('pdf-parse');
const sharp = require('sharp');

const app = express();
const PORT = process.env.PORT || 3000;

// ===== ENVIRONMENT VALIDATION =====
const requiredEnvVars = [
  'GEMINI_API_KEY',
  'MONGO_URI',
  'JWT_SECRET',
  'ENCRYPTION_KEY'
];

const missingEnvVars = requiredEnvVars.filter(
  (key) => !process.env[key]
);

if (missingEnvVars.length > 0) {
  throw new Error(
    `Missing required environment variables: ${missingEnvVars.join(', ')}`
  );
}

// ===== ENCRYPTION =====
const _rawKey = process.env.ENCRYPTION_KEY;

if (Buffer.byteLength(_rawKey, 'utf8') !== 32) {
  throw new Error('ENCRYPTION_KEY must be exactly 32 bytes');
}

const ENCRYPTION_KEY = Buffer.from(_rawKey, 'utf8');
const IV_LENGTH = 16;

function encrypt(text) {
  if (!text) return '';
  let iv = crypto.randomBytes(IV_LENGTH);
  let cipher = crypto.createCipheriv('aes-256-cbc', ENCRYPTION_KEY, iv);
  let encrypted = cipher.update(text);
  encrypted = Buffer.concat([encrypted, cipher.final()]);
  return iv.toString('hex') + ':' + encrypted.toString('hex');
}

function decrypt(text) {
  if (!text || !text.includes(':')) return text;
  let textParts = text.split(':');
  let iv = Buffer.from(textParts.shift(), 'hex');
  let encryptedText = Buffer.from(textParts.join(':'), 'hex');
  let decipher = crypto.createDecipheriv('aes-256-cbc', ENCRYPTION_KEY, iv);
  let decrypted = decipher.update(encryptedText);
  decrypted = Buffer.concat([decrypted, decipher.final()]);
  return decrypted.toString();
}


// ===== SETUP =====
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(express.static(__dirname));
app.use('/uploads', express.static(path.join(__dirname, 'uploads')));

if (!fs.existsSync('./uploads')) fs.mkdirSync('./uploads');

// ===== RATE LIMITING =====
const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 100, // Limit each IP to 100 requests per windowMs
  message: { error: 'Too many requests, please try again later.' }
});

const applyLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: 10, // Limit each IP to 10 applications per hour
  message: { error: 'Application limit reached. Please try again in an hour.' }
});

app.use('/api/auth/', apiLimiter);
// No global rate limit for all application routes to prevent blocking the dashboard

// ===== GOOGLE GEMINI =====
const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);

// ===== MULTER =====
const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, './uploads'),
  filename: (req, file, cb) => {
    const unique = Date.now() + '-' + Math.round(Math.random() * 1e9);
    cb(null, unique + path.extname(file.originalname));
  }
});
const upload = multer({
  storage,
  limits: { fileSize: 5 * 1024 * 1024 }, // 5MB limit
  fileFilter: (req, file, cb) => {
    const allowedMimeTypes = ['application/pdf', 'image/jpeg', 'image/png'];
    if (!allowedMimeTypes.includes(file.mimetype)) {
      return cb(new Error('Invalid file type. Only PDF for CV and JPG/PNG for images allowed.'));
    }
    cb(null, true);
  }
});

// ===== MONGODB =====
mongoose.connect(process.env.MONGO_URI)
  .then(() => console.log('✅ MongoDB connected'))
  .catch(err => console.error('❌ MongoDB error:', err.message));

// ===== MODELS =====
const userSchema = new mongoose.Schema({
  name: { type: String, required: true },
  email: { type: String, required: true, unique: true, lowercase: true },
  password: { type: String, required: true },
  type: { type: String, enum: ['user', 'company'], default: 'user' },
  headline: { type: String, default: '' },
  bio: { type: String, default: '' },
  location: { type: String, default: '' },
  savedJobs: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Job' }],
  createdAt: { type: Date, default: Date.now }
});
const User = mongoose.model('User', userSchema);

const jobSchema = new mongoose.Schema({
  companyId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  companyName: String,
  title: { type: String, required: true },
  description: { type: String, required: true },
  category: String,
  skills: String,
  experience: String,
  location: { type: String, default: '' },
  salary: { type: Number, default: 0 },
  jobType: { type: String, enum: ['remote', 'hybrid', 'onsite', ''], default: '' },
  imageUrl: String,
  createdAt: { type: Date, default: Date.now }
});
const Job = mongoose.model('Job', jobSchema);

const applicationSchema = new mongoose.Schema({
  jobId: { type: mongoose.Schema.Types.ObjectId, ref: 'Job', required: true },
  jobTitle: String,
  companyId: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  applicantId: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  applicantName: String,
  applicantEmail: String,
  experience: Number,
  cvUrl: String,
  score: { type: Number, default: 0 },
  atsScore: { type: Number, default: 0 },
  trustScore: { type: Number, default: 0 },
  readabilityScore: { type: Number, default: 0 },
  feedback: String,
  summary: String,
  suggestions: [String],
  strengths: [String],
  gaps: [String],
  isSpam: { type: Boolean, default: false },
  fraudAlert: String,
  status: { type: String, enum: ['pending', 'accepted', 'rejected'], default: 'pending' },
  createdAt: { type: Date, default: Date.now }
});
const Application = mongoose.model('Application', applicationSchema);

// ===== JWT =====
const JWT_SECRET = process.env.JWT_SECRET;

if (!JWT_SECRET) {
  throw new Error('JWT_SECRET is required');
}

function authMiddleware(req, res, next) {
  const authHeader = req.headers['authorization'];
  if (!authHeader) return res.status(401).json({ error: 'No token provided' });
  const token = authHeader.replace('Bearer ', '');
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    req.user = decoded;
    next();
  } catch {
    res.status(401).json({ error: 'Invalid token' });
  }
}

function companyOnly(req, res, next) {
  if (req.user.type !== 'company') return res.status(403).json({ error: 'Companies only' });
  next();
}

// ===== ATS VALIDATION =====
function validateATS(cvText, filePath, pageCount = 1) {
  const issues = [];
  const cleaned = cvText.replace(/\s+/g, ' ').trim();
  const charCount = cleaned.length;

  // 1. Minimum Text Requirement (A real CV has at least 500 chars)
  if (charCount < 400) {
    issues.push('NO_TEXT');
  }

  // 2. Page Count Limit
  if (pageCount > 6) {
    issues.push('TOO_MANY_PAGES');
  }

  // 3. Text Density Check (Chars per page)
  // A standard page of text is ~2500 chars. 
  // Below 800 chars/page is highly suspicious for a CV.
  const density = charCount / pageCount;
  if (density < 700) { 
    issues.push('IMAGE_HEAVY');
  }

  // 4. Size-to-Text Ratio Check
  // Text PDFs are efficient (~30-80 bytes/char). 
  // Image PDFs are inefficient (~150-1000+ bytes/char).
  if (fs.existsSync(filePath)) {
    const stats = fs.statSync(filePath);
    const ratio = stats.size / Math.max(charCount, 1);
    
    // If the file is large (>150KB) but has very little text relative to its size
    if (stats.size > 150000 && ratio > 120) {
      issues.push('IMAGE_HEAVY');
    }
  }

  // 5. Check for common CV sections
  const hasContact = /(\+?\d[\d\s\-]{7,}|[\w.]+@[\w.]+\.\w+)/i.test(cvText); 
  const hasSection = /(experience|education|skills|summary|profile|خبرة|تعليم|مهارات|نبذة|سيرة)/i.test(cvText);

  if (!hasContact) issues.push('NO_CONTACT');
  if (!hasSection) issues.push('NO_SECTIONS');

  // 6. Detect scrambled text
  const gibberishRatio = (cvText.match(/[^\x20-\x7E\n\r\t\u0600-\u06FF]/g) || []).length / Math.max(cvText.length, 1);
  if (gibberishRatio > 0.15) issues.push('ENCODING_ISSUES'); // Stricter threshold

  return issues;
}

// ===== GEMINI AI ANALYSIS =====
async function analyzeWithGemini(cvText, job, applicantName, experience) {
  const model = genAI.getGenerativeModel({ 
    model: 'gemini-2.0-flash',
    generationConfig: { temperature: 0.1 }
  });

  const cvSnippet = cvText.substring(0, 4000);

  const prompt = `You are a strict, senior HR recruiter and ATS expert. Analyze the CV below. 
CRITICAL RULE 1: If the candidate's background is completely unrelated to the job title and requirements (e.g., a teacher applying for a Software Engineer role), you MUST be brutal. The score MUST be between 0 and 2. 
CRITICAL RULE 2: If the CV has very sparse text, looks like a presentation, or uses complex visual layouts, you MUST penalize the ATS Score significantly (below 4). 
CRITICAL RULE 3: Do NOT be encouraging or "nice" if the match is poor. We want high-precision filtering. Only high scores (8+) should go to candidates who truly fit.
CRITICAL RULE 4: If the "Required Skills" are missing from the CV, deduct at least 2 points per missing core skill.

IMPORTANT RULES FOR YOUR RESPONSE:
- Every suggestion MUST reference something SPECIFIC found (or missing) in THIS CV
- Do NOT give generic advice like "quantify your achievements" unless the CV truly has no numbers
- Do NOT repeat the same suggestion twice in different wording  
- Each suggestion must start with a concrete action verb and mention a specific skill, section, or detail from this CV
- Strengths must also be specific — mention actual tools, roles, or achievements you see in the CV

JOB REQUIREMENTS:
Title: ${job.title}
Company: ${job.companyName}
Category: ${job.category}
Required Skills: ${job.skills || 'Not specified'}
Required Experience: ${job.experience} years
Job Description: ${job.description}

APPLICANT INFO:
Name: ${applicantName}
Self-reported experience: ${experience} years

CV TEXT (extracted from PDF):
---
${cvSnippet}
---

Now return ONLY valid JSON (no markdown, no code fences, no explanation):
{
  "score": <integer 1-10, overall match between CV and job>,
  "atsScore": <integer 1-10, how well the CV would pass ATS filters: keywords, formatting, sections>,
  "trustScore": <integer 1-10, how credible and consistent the CV content appears>,
  "readabilityScore": <integer 1-10, how clear and well-structured the CV is>,
  "feedback": "<2-3 sentences referencing specific things in THIS CV vs this job>",
  "summary": "<1 sentence professional summary of the candidate's profile>",
  "strengths": [
    "<specific strength from THIS CV>"
  ],
  "suggestions": [
    "<specific tip referencing THIS CV>"
  ],
  "gaps": [
    "<specifically identify career gaps or missing critical skills with a brief 1-step fix/plan>"
  ],
  "alternativeJobs": [
    "<suggest 2-3 other job titles this person is a better fit for based on their CV content>"
  ]
}`;

  const result = await model.generateContent(prompt);
  const text = result.response.text().trim();
  const clean = text.replace(/```json\n?/g, '').replace(/```\n?/g, '').trim();
  return JSON.parse(clean);
}

// ===== FALLBACK LOCAL ANALYSIS =====
// ===== FALLBACK LOCAL ANALYSIS =====
function analyzeLocally(cvText, job, applicantName, experience) {
  const cvLower = cvText.toLowerCase();
  const jobTitleLower = job.title.toLowerCase();
  const jobSkills = (job.skills || '').toLowerCase().split(',').map(s => s.trim()).filter(Boolean);

  let matchScore = 0;
  let matchedSkills = [];
  let missingSkills = [];

  const requiredExp = parseInt(job.experience) || 0;
  const applicantExp = parseInt(experience) || 0;

  // 1. Role Context Check (Crucial for Mismatch Detection)
  const isTechRole = /(software|engineer|developer|programmer|coder|tech|web|data|cloud|devops)/i.test(jobTitleLower);
  const hasTechKeywords = /(javascript|python|java|cpp|node|react|html|css|sql|git|docker|api|programming|development|coding)/i.test(cvLower);

  // If it's a tech role but NO tech keywords exist -> Brutal penalty
  if (isTechRole && !hasTechKeywords) {
    matchScore = 5; // Will lead to score 1
  } else {
    // 2. Skill Matching (Less generous: 10 points instead of 15)
    jobSkills.forEach(skill => {
      if (skill && cvLower.includes(skill)) { 
        matchScore += 10; 
        matchedSkills.push(skill); 
      } else if (skill) { 
        missingSkills.push(skill); 
      }
    });

    // 3. Experience Matching
    if (applicantExp >= requiredExp) matchScore += 15;
    else if (applicantExp >= requiredExp / 2) matchScore += 5;
    else matchScore -= 10; // Penalty for very low experience

    // 4. Structural Integrity
    const hasEducation     = /education|university|bachelor|master|degree|college|تعليم|جامعة/i.test(cvText);
    const hasExperience    = /experience|worked|position|role|company|employer|خبرة|عمل/i.test(cvText);
    const hasSections      = hasEducation || hasExperience;
    
    if (hasEducation)  matchScore += 5;
    if (hasExperience) matchScore += 10;
    if (!hasSections)  matchScore -= 20;
  }

  // Final Scoring Logic
  let score = Math.min(10, Math.max(0, Math.round(matchScore / 10)));
  
  // Hard cap for complete mismatches
  if (isTechRole && !hasTechKeywords) score = Math.min(score, 2);

  const skillMatchRate = jobSkills.length > 0 ? Math.round((matchedSkills.length / jobSkills.length) * 100) : 0;
  const expGap = requiredExp - applicantExp;

  let feedback;
  if (score >= 8) {
    feedback = `${applicantName} is a strong match for the ${job.title} position. Their background aligns well with the required expertise.`;
  } else if (score >= 5) {
    feedback = `${applicantName} shows some relevant skills but lacks critical alignment in key areas. Match rate is approximately ${skillMatchRate}%.`;
  } else if (score >= 3) {
    feedback = `${applicantName} has a significant gap between their profile and the ${job.title} requirements.`;
  } else {
    feedback = `CRITICAL MISMATCH: The candidate's background does not appear to be relevant to the ${job.title} role. Recommend rejection.`;
  }

  let strengths = [];
  if (matchedSkills.length > 0) strengths.push('Matched skills: ' + matchedSkills.slice(0,2).join(', '));
  if (applicantExp >= requiredExp) strengths.push('Meets required experience');
  
  let suggestions = [];
  if (missingSkills.length > 0) suggestions.push('Missing core skills: ' + missingSkills.slice(0,3).join(', '));
  if (isTechRole && !hasTechKeywords) suggestions.push('Candidate needs to provide a technical CV for this role');

  return {
    score,
    feedback,
    strengths: strengths.slice(0, 3),
    suggestions: suggestions.slice(0, 3),
    gaps: missingSkills.slice(0, 5),
    alternativeJobs: []
  };
}

// ===== AUTH ROUTES =====
app.post('/api/auth/register', async (req, res) => {
  try {
    const { name, email, password, type } = req.body;
    if (!name || !email || !password) return res.status(400).json({ error: 'All fields required' });
    if (password.length < 6) return res.status(400).json({ error: 'Password must be at least 6 characters' });

    const existing = await User.findOne({ email });
    if (existing) return res.status(400).json({ error: 'Email already registered' });

    const hashed = await bcrypt.hash(password, 10);
    const user = await User.create({ name, email, password: hashed, type: type || 'user' });
    const token = jwt.sign({ id: user._id, email: user.email, type: user.type, name: user.name }, JWT_SECRET, { expiresIn: '7d' });
    res.json({ token, user: { id: user._id, name: user.name, email: user.email, type: user.type } });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Server error' });
  }
});

app.post('/api/auth/login', async (req, res) => {
  try {
    const { email, password } = req.body;
    if (!email || !password) return res.status(400).json({ error: 'Email and password required' });

    const user = await User.findOne({ email });
    if (!user) return res.status(400).json({ error: 'Invalid email or password' });

    const match = await bcrypt.compare(password, user.password);
    if (!match) return res.status(400).json({ error: 'Invalid email or password' });

    const token = jwt.sign({ id: user._id, email: user.email, type: user.type, name: user.name }, JWT_SECRET, { expiresIn: '7d' });
    res.json({ token, user: { id: user._id, name: user.name, email: user.email, type: user.type } });
  } catch (err) {
    res.status(500).json({ error: 'Server error' });
  }
});

app.get('/api/me', authMiddleware, async (req, res) => {
  try {
    const user = await User.findById(req.user.id).select('-password');
    if (!user) return res.status(404).json({ error: 'User not found' });
    res.json({
      id: user._id,
      name: user.name,
      email: user.email,
      type: user.type,
      headline: user.headline || '',
      bio: user.bio || '',
      location: user.location || '',
      createdAt: user.createdAt
    });
  } catch (err) {
    res.status(500).json({ error: 'Server error' });
  }
});

app.patch('/api/me', authMiddleware, async (req, res) => {
  try {
    const { name, headline, bio, location } = req.body;
    const updates = {};
    if (typeof name === 'string') {
      const t = name.trim();
      if (t) updates.name = t;
    }
    if (typeof headline === 'string') updates.headline = headline.trim().slice(0, 160);
    if (typeof bio === 'string') updates.bio = bio.trim().slice(0, 4000);
    if (typeof location === 'string') updates.location = location.trim().slice(0, 120);
    if (!Object.keys(updates).length) return res.status(400).json({ error: 'No valid fields to update' });

    const user = await User.findByIdAndUpdate(req.user.id, { $set: updates }, { new: true }).select('-password');
    if (!user) return res.status(404).json({ error: 'User not found' });
    res.json({
      user: {
        id: user._id,
        name: user.name,
        email: user.email,
        type: user.type,
        headline: user.headline || '',
        bio: user.bio || '',
        location: user.location || ''
      }
    });
  } catch (err) {
    res.status(500).json({ error: 'Server error' });
  }
});

// ===== JOB ROUTES =====
app.get('/api/jobs', async (req, res) => {
  try {
    const { search, category, location, salary } = req.query;
    let query = {};
    if (category && category !== 'all') query.category = category;
    if (location && location !== 'all') query.jobType = location;
    if (salary && salary !== '0') query.salary = { $gte: parseInt(salary) };
    
    if (search) {
      query.$or = [
        { title: { $regex: search, $options: 'i' } },
        { description: { $regex: search, $options: 'i' } },
        { companyName: { $regex: search, $options: 'i' } },
        { skills: { $regex: search, $options: 'i' } }
      ];
    }
    const jobs = await Job.find(query).sort({ createdAt: -1 });
    res.json(jobs);
  } catch (err) {
    res.status(500).json({ error: 'Server error' });
  }
});

app.get('/api/jobs/mine', authMiddleware, companyOnly, async (req, res) => {
  try {
    const jobs = await Job.find({ companyId: req.user.id }).sort({ createdAt: -1 });
    res.json(jobs);
  } catch (err) {
    res.status(500).json({ error: 'Server error' });
  }
});

app.get('/api/jobs/saved', authMiddleware, async (req, res) => {
  try {
    const user = await User.findById(req.user.id).populate('savedJobs');
    res.json(user.savedJobs);
  } catch (err) {
    res.status(500).json({ error: 'Server error' });
  }
});

app.get('/api/jobs/:id', async (req, res) => {
  try {
    const job = await Job.findById(req.params.id);
    if (!job) return res.status(404).json({ error: 'Job not found' });
    res.json(job);
  } catch (err) {
    res.status(500).json({ error: 'Server error' });
  }
});

app.post('/api/jobs', authMiddleware, companyOnly, upload.single('image'), async (req, res) => {
  try {
    const { title, description, category, skills, experience, location, salary, jobType } = req.body;
    if (!title || !description) return res.status(400).json({ error: 'Title and description are required' });

    const company = await User.findById(req.user.id);
    let imageUrl = null;

    if (req.file) {
      const compressedName = 'comp-' + req.file.filename;
      const compressedPath = path.join('uploads', compressedName);
      
      await sharp(req.file.path)
        .resize(800, 800, { fit: 'inside', withoutEnlargement: true })
        .toFormat('jpeg', { quality: 80 })
        .toFile(compressedPath);
      
      // Delete original
      try { fs.unlinkSync(req.file.path); } catch(e) {}
      imageUrl = '/uploads/' + compressedName;
    }

    const job = await Job.create({
      companyId: req.user.id,
      companyName: company.name,
      title, description, category, skills, experience, imageUrl,
      location: location || '',
      salary: parseInt(salary) || 0,
      jobType: jobType || ''
    });
    res.json(job);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Server error' });
  }
});

app.delete('/api/jobs/:id', authMiddleware, companyOnly, async (req, res) => {
  try {
    const job = await Job.findOne({ _id: req.params.id, companyId: req.user.id });
    if (!job) return res.status(404).json({ error: 'Job not found' });
    await job.deleteOne();
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'Server error' });
  }
});

app.get('/api/jobs/:id/stats', authMiddleware, companyOnly, async (req, res) => {
  try {
    const jobId = new mongoose.Types.ObjectId(req.params.id);
    const stats = await Application.aggregate([
      { $match: { jobId: jobId, companyId: new mongoose.Types.ObjectId(req.user.id) } },
      { $group: {
          _id: '$jobId',
          totalApplicants: { $sum: 1 },
          avgScore: { $avg: '$score' },
          acceptedCount: { $sum: { $cond: [{ $eq: ['$status', 'accepted'] }, 1, 0] } }
      }}
    ]);
    res.json(stats[0] || { totalApplicants: 0, avgScore: 0, acceptedCount: 0 });
  } catch (err) {
    res.status(500).json({ error: 'Server error' });
  }
});

app.post('/api/jobs/:id/save', authMiddleware, async (req, res) => {
  try {
    const user = await User.findById(req.user.id);
    const jobId = req.params.id;
    const isSaved = user.savedJobs.includes(jobId);

    if (isSaved) {
      user.savedJobs = user.savedJobs.filter(id => id.toString() !== jobId);
    } else {
      user.savedJobs.push(jobId);
    }
    await user.save();
    res.json({ success: true, isSaved: !isSaved });
  } catch (err) {
    res.status(500).json({ error: 'Server error' });
  }
});


// ===== APPLICATION + GEMINI AI ANALYSIS =====
app.post('/api/applications', upload.fields([{ name: 'cv', maxCount: 1 }, { name: 'coverLetter', maxCount: 1 }]), async (req, res) => {
  try {
    const { jobId, experienceLevel, name, email } = req.body;
    const cvFile = req.files && req.files['cv'] && req.files['cv'][0];
    if (!jobId || !cvFile) {
      return res.status(400).json({ error: 'Job ID and CV (PDF) are required' });
    }

    const job = await Job.findById(jobId);
    if (!job) return res.status(404).json({ error: 'Job not found' });

    // Optional: Get applicantId from token
    let applicantId = null;
    let finalName = name;
    let finalEmail = email;
    
    const authHeader = req.headers['authorization'];
    if (authHeader) {
      try {
        const token = authHeader.replace('Bearer ', '');
        const decoded = jwt.verify(token, JWT_SECRET);
        applicantId = decoded.id;
        const user = await User.findById(applicantId);
        if (user) {
          // Prioritize profile info
          finalName = user.name || finalName;
          finalEmail = user.email || finalEmail;
        }
      } catch (e) {}
    }

    if (!finalName || !finalEmail) {
       try { fs.unlinkSync(cvFile.path); } catch(e) {}
       return res.status(400).json({ error: 'Name and Email are required.' });
    }

    /* 
    if (applicantId) {
      const existing = await Application.findOne({ jobId, applicantId });
      if (existing) {
        try { fs.unlinkSync(cvFile.path); } catch(e) {}
        return res.status(400).json({ error: 'You have already applied for this position.' });
      }
    }
    */

    // ── Step 1: Extract Text ──
    let cvText = '';
    let pageCount = 1;
    try {
      const pdfBuffer = fs.readFileSync(cvFile.path);
      const pdfData = await pdfParse(pdfBuffer);
      cvText = pdfData.text || '';
      pageCount = pdfData.numpages || 1;
    } catch (e) {
      try { fs.unlinkSync(cvFile.path); } catch(err) {}
      return res.status(400).json({ error: 'Could not parse CV PDF' });
    }

    // ── Step 2: ATS Validation ──
    const atsIssues = validateATS(cvText, cvFile.path, pageCount);
    const atsWarnings = [];
    
    atsIssues.forEach(i => {
      if (i === 'NO_TEXT') atsWarnings.push('CV text is unreadable (possibly image-based)');
      if (i === 'IMAGE_HEAVY') atsWarnings.push('CV appears to be a presentation or image-heavy document.');
      if (i === 'TOO_MANY_PAGES') atsWarnings.push('Document is too long (limit is 6 pages).');
      if (i === 'NO_CONTACT')  atsWarnings.push('No contact details detected.');
      if (i === 'NO_SECTIONS') atsWarnings.push('No standard CV sections detected.');
    });

    if (atsIssues.includes('NO_TEXT') || atsIssues.includes('IMAGE_HEAVY') || atsIssues.includes('TOO_MANY_PAGES')) {
      try { fs.unlinkSync(cvFile.path); } catch(e) {}
      let errMsg = '❌ Rejected: This document is not a standard text-based CV.';
      if (atsIssues.includes('TOO_MANY_PAGES')) errMsg = '❌ Rejected: CV is too long (Max 6 pages).';
      if (atsIssues.includes('IMAGE_HEAVY') || atsIssues.includes('NO_TEXT')) errMsg = '❌ Rejected: Document appears to be an image or presentation. Please use a text-based PDF.';
      
      return res.status(400).json({ error: errMsg });
    }

    console.log(`📄 CV Processed: ${cvText.length} chars | ATS issues: ${atsIssues.join(', ') || 'none'}`);

    if (atsIssues.includes('IMAGE_HEAVY')) {
      try { fs.unlinkSync(cvFile.path); } catch(e) {}
      return res.status(400).json({
        error: '⚠️ Your PDF contains very little readable text — it may be a scanned document or heavily image-based. Please upload a text-based CV (created in Word, Google Docs, Canva export as PDF, etc.).'
      });
    }

    if (atsIssues.includes('ENCODING_ISSUES')) {
      try { fs.unlinkSync(cvFile.path); } catch(e) {}
      return res.status(400).json({
        error: '⚠️ Your PDF has encoding issues — the text extracted is unreadable. This usually happens with heavily designed CVs using special fonts. Please try saving as a standard PDF from Word or Google Docs.'
      });
    }

    console.log(`📄 CV extracted: ${cvText.length} chars | ATS issues: ${atsIssues.join(', ') || 'none'}`);

    // ── Step 3: AI Analysis ──
    let score = 5, feedback = '', suggestions = [], strengths = [];
    let gaps = [], alternativeJobs = [];
    let atsScore = 5, trustScore = 5, readabilityScore = 5;
    let isSpam = false, fraudAlert = null, summary = '';
    
    const geminiKey = process.env.GEMINI_API_KEY;
    const cvUrl = '/uploads/' + cvFile.filename;

    if (geminiKey && geminiKey.length > 10) {
      try {
        console.log('🤖 Running Robust Gemini AI analysis...');
        const analysisResult = await analyzeWithGemini(cvText, job, finalName, experienceLevel || 'N/A');
        
        // Defensive Mapping of AI Output
        score           = Math.min(10, Math.max(1, parseInt(analysisResult.score) || 5));
        atsScore        = Math.min(10, Math.max(1, parseInt(analysisResult.atsScore) || 5));
        trustScore      = Math.min(10, Math.max(1, parseInt(analysisResult.trustScore) || 5));
        readabilityScore = Math.min(10, Math.max(1, parseInt(analysisResult.readabilityScore) || 5));
        
        feedback        = analysisResult.feedback || 'Analysis complete.';
        summary         = analysisResult.summary  || '';
        suggestions     = Array.isArray(analysisResult.suggestions) ? analysisResult.suggestions.slice(0, 5) : [];
        strengths       = Array.isArray(analysisResult.strengths)   ? analysisResult.strengths.slice(0, 5)   : [];
        gaps            = Array.isArray(analysisResult.gaps)        ? analysisResult.gaps.slice(0, 3)        : [];
        
        // Spam/Fraud Detection Flags
        isSpam     = analysisResult.isSpam || false;
        fraudAlert = analysisResult.fraudAlert || null;

        // Append ATS warnings to suggestions if any
        atsWarnings.forEach(w => { if (suggestions.length < 5) suggestions.push('🚩 ATS Issue: ' + w); });
        if (fraudAlert) suggestions.push('⚠️ Security: ' + fraudAlert);

        console.log('✅ Analysis done. Match:', score, 'ATS:', atsScore);
      } catch (geminiErr) {
        console.warn('⚠️ Gemini failed, using local analysis:', geminiErr.message);
        const local = analyzeLocally(cvText, job, finalName, experienceLevel);
        score = local.score; feedback = local.feedback;
        suggestions = [...local.suggestions, ...atsWarnings].slice(0, 4);
        strengths = local.strengths;
        // Compute basic scores from local analysis
        atsScore = local.score;
        trustScore = Math.min(10, Math.max(1, local.score + 1));
        readabilityScore = Math.min(10, Math.max(1, local.score));
      }
    } else {
      console.log('📊 Running local analysis (no Gemini key)...');
      const local = analyzeLocally(cvText, job, finalName, experienceLevel);
      score = local.score; feedback = local.feedback;
      suggestions = [...local.suggestions, ...atsWarnings].slice(0, 4);
      strengths = local.strengths;
      atsScore = local.score;
      trustScore = Math.min(10, Math.max(1, local.score + 1));
      readabilityScore = Math.min(10, Math.max(1, local.score));
    }

    // Save application
    const application = await Application.create({
      jobId, jobTitle: job.title, companyId: job.companyId,
      applicantId,
      applicantName: finalName, applicantEmail: finalEmail,
      experienceLevel,
      cvUrl, score, atsScore, trustScore, readabilityScore,
      feedback, summary, suggestions, strengths,
      gaps, isSpam, fraudAlert
    });

    res.json({ score, atsScore, trustScore, readabilityScore, feedback, summary, suggestions, strengths, gaps, isSpam, fraudAlert, applicationId: application._id });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Server error: ' + err.message });
  }
});

app.post('/api/applications/pre-scan', upload.single('cv'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'CV file required' });
    let cvText = '';
    let pageCount = 1;
    try {
      const pdfBuffer = fs.readFileSync(req.file.path);
      const pdfData = await pdfParse(pdfBuffer);
      cvText = pdfData.text || '';
      pageCount = pdfData.numpages || 1;
    } catch (e) {
      try { fs.unlinkSync(req.file.path); } catch(err) {}
      return res.status(400).json({ error: 'Could not parse PDF' });
    }

    const atsIssues = validateATS(cvText, req.file.path, pageCount);
    if (atsIssues.includes('NO_TEXT') || atsIssues.includes('IMAGE_HEAVY') || atsIssues.includes('TOO_MANY_PAGES')) {
      try { fs.unlinkSync(req.file.path); } catch(e) {}
      let errMsg = 'Rejected: Not a standard CV.';
      if (atsIssues.includes('TOO_MANY_PAGES')) errMsg = 'Rejected: Document is too long (Max 6 pages).';
      if (atsIssues.includes('IMAGE_HEAVY') || atsIssues.includes('NO_TEXT')) errMsg = 'Rejected: PDF appears to be an image or presentation.';
      
      return res.status(400).json({ error: errMsg });
    }

    const model = genAI.getGenerativeModel({ model: 'gemini-2.0-flash' });
    const prompt = `Extract the following details from this CV text. If a field is not found, leave it as null or an empty array.
    Return ONLY JSON:
    {
      "name": "string",
      "email": "string",
      "role": "string (current or desired role)",
      "experienceYears": number,
      "experienceLevel": "fresh|junior|mid|senior|lead",
      "education": "student|bachelor|master|phd|other",
      "skills": ["string"],
      "location": "string",
      "linkedin": "url",
      "portfolio": "url",
      "industry": "string",
      "language": "A1|A2|B1|B2|C1|C2"
    }

    CV TEXT:
    ${cvText.substring(0, 4000)}`;

    const result = await model.generateContent(prompt);
    const text = result.response.text().trim();
    const clean = text.replace(/```json\n?/g, '').replace(/```\n?/g, '').trim();
    // Clean up file
    try { fs.unlinkSync(req.file.path); } catch(e) {}
    
    try {
      res.json(JSON.parse(clean));
    } catch (e) {
      console.warn('AI returned non-JSON for scan:', clean);
      res.json({ name: null, email: null }); // Fallback to empty success
    }
  } catch (err) {
    console.error('Pre-scan error:', err);
    res.status(500).json({ error: 'Scan failed' });
  }
});

// ===== APPLICANT ROUTES =====
app.get('/api/applications/company', authMiddleware, companyOnly, async (req, res) => {
  try {
    const apps = await Application.find({ companyId: req.user.id }).sort({ createdAt: -1 });
    res.json(apps);
  } catch (err) {
    res.status(500).json({ error: 'Server error' });
  }
});

// ===== MESSAGE MODEL =====
const messageSchema = new mongoose.Schema({
  applicationId: { type: mongoose.Schema.Types.ObjectId, required: true },
  senderId: { type: mongoose.Schema.Types.ObjectId, required: true },
  senderName: String,
  text: { type: String, required: true },
  createdAt: { type: Date, default: Date.now }
});
const Message = mongoose.model('Message', messageSchema);

app.get('/api/messages/:applicationId', authMiddleware, async (req, res) => {
  try {
    const msgs = await Message.find({ applicationId: req.params.applicationId }).sort({ createdAt: 1 });
    res.json(msgs);
  } catch (err) {
    res.status(500).json({ error: 'Failed to load messages' });
  }
});

app.post('/api/messages/:applicationId', authMiddleware, async (req, res) => {
  try {
    const app = await Application.findById(req.params.applicationId);
    if (!app) return res.status(404).json({ error: 'Application not found' });
    
    // Ensure user is either the applicant or the company
    if (app.applicantId.toString() !== req.user.id && app.companyId.toString() !== req.user.id) {
      return res.status(403).json({ error: 'Unauthorized' });
    }

    const msg = new Message({
      applicationId: app._id,
      senderId: req.user.id,
      senderName: req.user.name,
      text: req.body.text
    });
    await msg.save();
    res.json(msg);
  } catch (err) {
    res.status(500).json({ error: 'Failed to send message' });
  }
});

app.get('/api/applications/job/:jobId', authMiddleware, companyOnly, async (req, res) => {
  try {
    const apps = await Application.find({ jobId: req.params.jobId, companyId: req.user.id }).sort({ score: -1 });
    res.json(apps);
  } catch (err) {
    res.status(500).json({ error: 'Server error' });
  }
});

app.get('/api/applications/me', authMiddleware, async (req, res) => {
  try {
    const apps = await Application.find({ applicantId: req.user.id }).sort({ createdAt: -1 });
    res.json(apps);
  } catch (err) {
    res.status(500).json({ error: 'Server error' });
  }
});

app.patch('/api/applications/:id/status', authMiddleware, companyOnly, async (req, res) => {
  try {
    const { status } = req.body;
    if (!['pending', 'accepted', 'rejected'].includes(status))
      return res.status(400).json({ error: 'Invalid status' });
    const doc = await Application.findOne({ _id: req.params.id, companyId: req.user.id });
    if (!doc) return res.status(404).json({ error: 'Application not found' });
    doc.status = status;
    await doc.save();

    // Automatically create a welcome message if accepted
    if (status === 'accepted') {
      const existingMsg = await Message.findOne({ applicationId: doc._id });
      if (!existingMsg) {
        const welcome = new Message({
          applicationId: doc._id,
          senderId: req.user.id,
          senderName: req.user.name,
          text: `Hello! We are pleased to inform you that your application for "${doc.jobTitle}" has been accepted. We would like to schedule an interview with you.`
        });
        await welcome.save();
      }
    }

    res.json({ success: true, status });
  } catch (err) { res.status(500).json({ error: 'Server error' }); }
});

app.delete('/api/applications/:id', authMiddleware, async (req, res) => {
  try {
    const appId = req.params.id;
    const userId = req.user.id;
    
    // Ensure IDs are valid ObjectIds
    if (!mongoose.Types.ObjectId.isValid(appId)) {
      return res.status(400).json({ error: 'Invalid application ID' });
    }

    console.log(`🗑️ DELETE REQ: App ${appId} | User ${userId}`);

    const doc = await Application.findOne({ 
      _id: new mongoose.Types.ObjectId(appId), 
      $or: [
        { companyId: new mongoose.Types.ObjectId(userId) },
        { applicantId: new mongoose.Types.ObjectId(userId) }
      ]
    });

    if (!doc) {
      console.warn(`❌ Delete failed: No match for App ${appId} and User ${userId}`);
      return res.status(404).json({ error: 'Application not found or you are not authorized to delete it.' });
    }

    // Delete associated file if it exists
    if (doc.cvUrl) {
      // doc.cvUrl is "/uploads/file.pdf" -> we need "uploads/file.pdf"
      const relativePath = doc.cvUrl.startsWith('/') ? doc.cvUrl.substring(1) : doc.cvUrl;
      const filePath = path.join(__dirname, relativePath);
      
      console.log(`📁 Deleting file: ${filePath}`);
      if (fs.existsSync(filePath)) {
        try { 
          fs.unlinkSync(filePath); 
          console.log('✅ File unlinked');
        } catch(e) { 
          console.error('File unlink error:', e.message); 
        }
      } else {
        console.warn('⚠️ File does not exist on disk:', filePath);
      }
    }

    await doc.deleteOne();
    console.log(`✅ Database entry ${appId} deleted`);
    res.json({ success: true });
  } catch (err) { 
    console.error('Delete error:', err);
    res.status(500).json({ error: 'Internal Server Error: ' + err.message }); 
  }
});


app.get('/api/applications/:id/interview-prep', authMiddleware, async (req, res) => {
  try {
    const appId = req.params.id;
    if (!mongoose.Types.ObjectId.isValid(appId)) {
      return res.status(400).json({ error: 'Invalid Application ID' });
    }

    const app = await Application.findById(appId);
    if (!app) return res.status(404).json({ error: 'Application not found' });
    
    // Defensive check: ensure IDs exist before calling toString()
    const appUserId = app.applicantId ? app.applicantId.toString() : null;
    const appCompId = app.companyId ? app.companyId.toString() : null;
    const currentUserId = req.user.id;

    if (appUserId !== currentUserId && appCompId !== currentUserId) {
      console.warn(`Unauthorized access attempt to prep: User ${currentUserId} for App ${appId}`);
      return res.status(403).json({ error: 'Unauthorized: You do not have access to this application.' });
    }

    const job = await Job.findById(app.jobId);
    if (!job) return res.status(404).json({ error: 'Job not found' });

    const model = genAI.getGenerativeModel({ model: 'gemini-2.0-flash' });
    const prompt = `You are a professional HR interviewer. Based on the following job description and the candidate's application, generate 5 challenging interview questions tailored to this specific candidate.
    For each question, provide a "Pro Tip" on how to answer it effectively.
    
    JOB: ${job.title}
    DESCRIPTION: ${job.description}
    CANDIDATE SCORE: ${app.score}/10
    CANDIDATE FEEDBACK: ${app.feedback}
    
    Return the response in JSON format:
    {
      "questions": [
        { "q": "Question text", "tip": "Strategy to answer" }
      ]
    }`;

    const result = await model.generateContent(prompt);
    const text = result.response.text();
    
    try {
      const start = text.indexOf('{');
      const end = text.lastIndexOf('}') + 1;
      if (start === -1 || end === 0) throw new Error('No JSON found');
      res.json(JSON.parse(text.substring(start, end)));
    } catch (parseErr) {
      throw new Error('Format Error');
    }
  } catch (err) {
    console.error('Interview Prep Error (Switching to Fallback):', err.message);
    
    // SMART FALLBACK: Professional questions that always look good
    const fallbackQuestions = [
      { q: "Can you describe a challenging project you worked on and how you handled it?", tip: "Use the STAR method: Situation, Task, Action, Result." },
      { q: "What are your greatest professional strengths and how do they apply to this role?", tip: "Connect your strengths directly to the job description." },
      { q: "How do you stay updated with the latest trends and technologies in your field?", tip: "Mention specific blogs, courses, or communities you follow." },
      { q: "Describe a time you had to work with a difficult team member.", tip: "Show your soft skills and ability to remain professional." },
      { q: "Where do you see yourself in 5 years, and how does this role help you get there?", tip: "Show ambition but also commitment to the company's growth." }
    ];
    
    res.json({ questions: fallbackQuestions, isFallback: true });
  }
});

app.listen(PORT, () => {
  console.log(`\n🚀 HireMatch (Robust) running on http://localhost:${PORT}`);
  console.log(`🤖 Gemini AI: ${process.env.GEMINI_API_KEY ? '✅ Enabled' : '❌ No key found'}\n`);
});