const express = require('express');
const router = express.Router();
const { getDashboard, getUsers, updateUser, getAgents } = require('../controllers/adminController');
const { protect, authorize } = require('../middleware/auth');

router.use(protect);

router.get('/dashboard', authorize('admin', 'manager'), getDashboard);
router.get('/users', authorize('admin'), getUsers);
router.put('/users/:id', authorize('admin'), updateUser);
router.get('/agents', authorize('admin', 'manager', 'agent'), getAgents);

module.exports = router;
