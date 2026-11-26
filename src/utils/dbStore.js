const mongoose = require('mongoose');
const crypto = require('crypto');

const collectionMapping = {
  attendance: 'attendances',
  schedules: 'schedules',
  employees: 'employees',
  leavePolicies: 'leavepolicies',
  leaveBalances: 'leavebalances',
  leaveRequests: 'leaverequests',
  departments: 'departments',
  designations: 'designations',
  shifts: 'shifts',
  notifications: 'notifications',
  holidays: 'holidays',
  meetings: 'meetings',
  documents: 'documents',
  salaryRecords: 'salaryrecords',
  overtimes: 'overtimes',
  resignations: 'resignations',
  auditLogs: 'auditlogs',
  settings: 'settings',
  tasks: 'tasks',
  workUpdates: 'workupdates',
  users: 'users',
  workCategories: 'workcategories',
  workCounts: 'workcounts'
};

const buildIdQuery = (id) => {
  const queries = [{ _id: id }, { id: id }];
  if (typeof id === 'string' && id.length === 24 && mongoose.Types.ObjectId.isValid(id)) {
    queries.push({ _id: new mongoose.Types.ObjectId(id) });
  }
  return { $or: queries };
};

class Collection {
  constructor(name) {
    this.name = name;
    this.mongoName = collectionMapping[name] || name.toLowerCase();
    this.items = [];
    this.initialized = false;
  }

  getDbCollection() {
    if (mongoose.connection && mongoose.connection.readyState === 1 && mongoose.connection.db) {
      return mongoose.connection.db.collection(this.mongoName);
    }
    return null;
  }

  async loadFromMongo() {
    const col = this.getDbCollection();
    if (col) {
      try {
        const docs = await col.find({}).toArray();
        this.items = docs;
        this.initialized = true;
        this.lastSync = Date.now();
        return docs;
      } catch (err) {
        console.error(`[dbStore] Failed to load collection ${this.mongoName} from MongoDB:`, err.message);
      }
    }
    return this.items;
  }

  async syncWithMongo() {
    return await this.loadFromMongo();
  }

  find(query = {}) {
    if (Object.keys(query).length === 0) return [...this.items];

    return this.items.filter(item => {
      for (const key of Object.keys(query)) {
        if (query[key] !== undefined && item[key] !== query[key]) {
          return false;
        }
      }
      return true;
    });
  }

  findOne(query = {}) {
    const results = this.find(query);
    return results.length > 0 ? results[0] : null;
  }

  findById(id) {
    return this.items.find(item => item._id === id || item.id === id) || null;
  }

  create(doc) {
    const newDoc = {
      _id: doc._id || crypto.randomUUID(),
      ...doc,
      createdAt: doc.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    this.items.push(newDoc);

    const col = this.getDbCollection();
    if (col) {
      col.insertOne({ ...newDoc }).catch(err => {
        console.error(`[dbStore] Error inserting doc into MongoDB ${this.mongoName}:`, err.message);
      });
    }

    return newDoc;
  }

  insertMany(docs) {
    return docs.map(d => this.create(d));
  }

  findByIdAndUpdate(id, updateData, options = { new: true }) {
    const index = this.items.findIndex(item => item._id === id || item.id === id);
    if (index === -1) return null;

    const actualId = this.items[index]._id;
    this.items[index] = {
      ...this.items[index],
      ...updateData,
      _id: actualId,
      updatedAt: new Date().toISOString()
    };

    const col = this.getDbCollection();
    if (col) {
      const { _id, id: removeId, ...safeUpdateData } = updateData;
      safeUpdateData.updatedAt = this.items[index].updatedAt;
      col.updateOne(buildIdQuery(actualId), { $set: safeUpdateData }).catch(err => {
        console.error(`[dbStore] Error updating doc in MongoDB ${this.mongoName}:`, err.message);
      });
    }

    return this.items[index];
  }

  updateOne(query, updateData) {
    const item = this.findOne(query);
    if (!item) return null;
    return this.findByIdAndUpdate(item._id, updateData);
  }

  findByIdAndDelete(id) {
    const item = this.items.find(i => i._id === id || i.id === id);
    if (!item) return null;
    const actualId = item._id;
    this.items = this.items.filter(i => i._id !== actualId && i.id !== actualId);

    const col = this.getDbCollection();
    if (col) {
      col.deleteOne(buildIdQuery(actualId)).catch(err => {
        console.error(`[dbStore] Error deleting doc from MongoDB ${this.mongoName}:`, err.message);
      });
    }

    return item;
  }

  countDocuments(query = {}) {
    return this.find(query).length;
  }
}

const collections = {};
const getCollection = (name) => {
  if (!collections[name]) {
    collections[name] = new Collection(name);
  }
  return collections[name];
};

// Pre-register all known collections
Object.keys(collectionMapping).forEach(name => {
  getCollection(name);
});

const initAllCollections = async () => {
  for (const name of Object.keys(collections)) {
    await collections[name].loadFromMongo();
  }
};

module.exports = { getCollection, initAllCollections, collections };
