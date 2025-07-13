dotenv.config();
const express = require('express');
const app = express();
const http = require('http').createServer(app);
const mongoose = require('mongoose');
const dotenv = require('dotenv');
const path = require('path');
const session = require('express-session');
const MongoStore = require('connect-mongo');
const socketIO = require('socket.io');
const expressLayouts = require('express-ejs-layouts');


const PORT = process.env.PORT || 3000;

// DB Connection
mongoose.connect(process.env.MONGO_URI, {
  useNewUrlParser: true,
  useUnifiedTopology: true,
}).then(() => console.log("✅ MongoDB Connected"));

// Session Middleware
const sessionMiddleware = session({
  secret: process.env.SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  store: MongoStore.create({ mongoUrl: process.env.MONGO_URI })
});
app.use(sessionMiddleware);

// Middlewares
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, 'public')));
app.use(expressLayouts);

// View Engine
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.set('layout', 'layout');


// global middleware
app.use((req, res, next) => {
  res.locals.user = req.session.user || null;
  next();
});

// Routes
app.use('/', require('./routes/index'));
app.use('/auth', require('./routes/auth'));
app.use('/room', require('./routes/room'));

// Socket.IO
const io = socketIO(http);
io.use((socket, next) => {
  sessionMiddleware(socket.request, {}, next);
});
require('./sockets/chat')(io);

// Start Server
http.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
});