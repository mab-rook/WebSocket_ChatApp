import bcrypt from 'bcrypt';
import mongoose from 'mongoose';

const userSchema = new mongoose.Schema({
  username: { type: String, required: true },
  password: { type: String, required: true }
}, {
  autoIndex: false,
  // makes every lookup by username ignore case, and the unique index with it
  collation: { locale: 'en', strength: 2 },
  methods: {
    comparePassword(candidate: string) {
      return bcrypt.compare(candidate, this.password);
    }
  }
});

userSchema.index({ username: 1 }, { name: 'username_any_case', unique: true });

userSchema.pre('save', async function () {
  if (!this.isModified('password')) return;
  this.password = await bcrypt.hash(this.password, 10);
});

export const User = mongoose.model('User', userSchema);
