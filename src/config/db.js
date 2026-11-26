const mongoose = require('mongoose');
const { initAllCollections } = require('../utils/dbStore');

const connectDB = async () => {
  try {
    const conn = await mongoose.connect(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/ems_db', {
      serverSelectionTimeoutMS: 10000
    });
    console.log(`[Database] MongoDB Connected: ${conn.connection.host}`);
    await initAllCollections();
    console.log(`[Database] All data successfully loaded from MongoDB database.`);
    return true;
  } catch (error) {
    console.error(`[Database] MongoDB connection failed: ${error.message}`);
    throw error;
  }
};

module.exports = connectDB;
