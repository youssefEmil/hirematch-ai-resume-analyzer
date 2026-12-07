const mongoose = require('mongoose');
const fs = require('fs');
const path = require('path');
require('dotenv').config();

async function cleanup() {
  const mongoUri = process.env.MONGO_URI || 'mongodb://localhost:27001/hirematch';
  console.log(`Connecting to ${mongoUri}...`);
  
  try {
    await mongoose.connect(mongoUri);
    const db = mongoose.connection;

    // 1. Clear Database Collections
    const collections = ['users', 'jobs', 'applications'];
    for (const col of collections) {
      console.log(`Clearing collection: ${col}...`);
      await db.collection(col).deleteMany({});
    }
    console.log('✅ Database cleared.');

    // 2. Clear Uploads Directory
    const uploadsDir = path.join(__dirname, '..', 'uploads');
    if (fs.existsSync(uploadsDir)) {
      console.log(`Clearing uploads directory: ${uploadsDir}...`);
      const files = fs.readdirSync(uploadsDir);
      for (const file of files) {
        if (file !== '.gitkeep') { // Keep .gitkeep if it exists
          fs.unlinkSync(path.join(uploadsDir, file));
        }
      }
      console.log('✅ Uploads directory cleared.');
    } else {
      console.log('⚠️ Uploads directory not found.');
    }

    await mongoose.disconnect();
    console.log('🚀 Cleanup complete! System is clean.');
  } catch (err) {
    console.error('❌ Cleanup failed:', err);
  }
}

cleanup();
