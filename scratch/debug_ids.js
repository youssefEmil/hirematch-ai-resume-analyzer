const mongoose = require('mongoose');
require('dotenv').config();

async function getData() {
  const mongoUri = process.env.MONGO_URI || 'mongodb://localhost:27017/hirematch';
  await mongoose.connect(mongoUri);

  const apps = await mongoose.connection.collection('applications').find().toArray();
  console.log('--- Applications ---');
  apps.forEach(a => {
    console.log(`ID: ${a._id}, ApplicantId: ${a.applicantId}, Job: ${a.jobTitle}`);
  });

  const users = await mongoose.connection.collection('users').find().toArray();
  console.log('\n--- Users ---');
  users.forEach(u => {
    console.log(`ID: ${u._id}, Name: ${u.name}, Email: ${u.email}`);
  });

  await mongoose.disconnect();
}
getData();
