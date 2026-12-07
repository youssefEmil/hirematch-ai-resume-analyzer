const mongoose = require('mongoose');
require('dotenv').config();

const userSchema = new mongoose.Schema({
  name: String,
  email: String,
  type: String
});

const jobSchema = new mongoose.Schema({
  title: String,
  companyName: String,
  createdAt: Date
});

const applicationSchema = new mongoose.Schema({
  applicantName: String,
  jobTitle: String,
  status: String,
  createdAt: Date
});

async function getData() {
  await mongoose.connect(process.env.MONGO_URI || 'mongodb://localhost:27001/hirematch');
  
  const User = mongoose.model('User', userSchema);
  const Job = mongoose.model('Job', jobSchema);
  const Application = mongoose.model('Application', applicationSchema);

  console.log('--- Recent Users ---');
  const users = await User.find().sort({ _id: -1 }).limit(5);
  users.forEach(u => console.log(`${u.type}: ${u.name} (${u.email})`));

  console.log('\n--- Recent Jobs ---');
  const jobs = await Job.find().sort({ _id: -1 }).limit(5);
  jobs.forEach(j => console.log(`${j.title} @ ${j.companyName}`));

  console.log('\n--- Recent Applications ---');
  const apps = await Application.find().sort({ _id: -1 }).limit(5);
  apps.forEach(a => console.log(`${a.applicantName} applied for ${a.jobTitle} - Status: ${a.status}`));

  await mongoose.disconnect();
}

getData();
