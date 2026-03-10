const User = require('../models/User');
const Ticket = require('../models/Ticket');

// @desc    Get dashboard analytics
// @route   GET /api/admin/dashboard
// @access  Private (admin, manager)
const getDashboard = async (req, res, next) => {
    try {
        const [
            totalTickets,
            openTickets,
            inProgressTickets,
            resolvedTickets,
            closedTickets,
            criticalTickets,
            totalUsers,
            totalAgents,
        ] = await Promise.all([
            Ticket.countDocuments(),
            Ticket.countDocuments({ status: 'Open' }),
            Ticket.countDocuments({ status: { $in: ['Assigned', 'In Progress', 'Pending'] } }),
            Ticket.countDocuments({ status: 'Resolved' }),
            Ticket.countDocuments({ status: 'Closed' }),
            Ticket.countDocuments({ priority: 'Critical', status: { $nin: ['Resolved', 'Closed'] } }),
            User.countDocuments({ role: 'customer' }),
            User.countDocuments({ role: { $in: ['agent', 'manager'] } }),
        ]);

        // Tickets by category
        const byCategory = await Ticket.aggregate([
            { $group: { _id: '$category', count: { $sum: 1 } } },
            { $sort: { count: -1 } },
        ]);

        // Tickets by priority
        const byPriority = await Ticket.aggregate([
            { $group: { _id: '$priority', count: { $sum: 1 } } },
        ]);

        // Tickets per day (last 7 days)
        const last7Days = new Date();
        last7Days.setDate(last7Days.getDate() - 7);
        const ticketsOverTime = await Ticket.aggregate([
            { $match: { createdAt: { $gte: last7Days } } },
            {
                $group: {
                    _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } },
                    count: { $sum: 1 },
                },
            },
            { $sort: { _id: 1 } },
        ]);

        // Agent performance (ticket count + avg resolution time)
        const agentPerformance = await Ticket.aggregate([
            { $match: { assignedTo: { $ne: null } } },
            {
                $group: {
                    _id: '$assignedTo',
                    totalAssigned: { $sum: 1 },
                    resolved: { $sum: { $cond: [{ $eq: ['$status', 'Resolved'] }, 1, 0] } },
                    avgResolutionMs: {
                        $avg: {
                            $cond: [
                                { $and: [{ $ne: ['$resolvedAt', null] }, { $ne: ['$createdAt', null] }] },
                                { $subtract: ['$resolvedAt', '$createdAt'] },
                                null,
                            ],
                        },
                    },
                },
            },
            {
                $lookup: {
                    from: 'users',
                    localField: '_id',
                    foreignField: '_id',
                    as: 'agent',
                },
            },
            { $unwind: '$agent' },
            {
                $project: {
                    agentName: '$agent.name',
                    agentEmail: '$agent.email',
                    totalAssigned: 1,
                    resolved: 1,
                    avgResolutionHours: { $divide: ['$avgResolutionMs', 3600000] },
                },
            },
        ]);

        // SLA breached
        const slaBreached = await Ticket.countDocuments({
            slaDeadline: { $lt: new Date() },
            status: { $nin: ['Resolved', 'Closed'] },
        });

        // Avg CSAT rating
        const csatResult = await Ticket.aggregate([
            { $match: { 'feedback.rating': { $exists: true } } },
            { $group: { _id: null, avgRating: { $avg: '$feedback.rating' } } },
        ]);

        res.json({
            success: true,
            stats: {
                totalTickets,
                openTickets,
                inProgressTickets,
                resolvedTickets,
                closedTickets,
                criticalTickets,
                totalUsers,
                totalAgents,
                slaBreached,
                avgCsat: csatResult[0]?.avgRating?.toFixed(1) || 'N/A',
            },
            byCategory,
            byPriority,
            ticketsOverTime,
            agentPerformance,
        });
    } catch (error) {
        next(error);
    }
};

// @desc    Get all users
// @route   GET /api/admin/users
// @access  Private (admin)
const getUsers = async (req, res, next) => {
    try {
        const { role, search, page = 1, limit = 20 } = req.query;
        const query = {};
        if (role) query.role = role;
        if (search) query.$or = [
            { name: { $regex: search, $options: 'i' } },
            { email: { $regex: search, $options: 'i' } },
        ];

        const total = await User.countDocuments(query);
        const users = await User.find(query)
            .sort('-createdAt')
            .skip((page - 1) * limit)
            .limit(parseInt(limit));

        res.json({ success: true, users, total });
    } catch (error) {
        next(error);
    }
};

// @desc    Update user role/status
// @route   PUT /api/admin/users/:id
// @access  Private (admin)
const updateUser = async (req, res, next) => {
    try {
        const { role, isActive, department } = req.body;
        const user = await User.findByIdAndUpdate(
            req.params.id,
            { role, isActive, department },
            { new: true, runValidators: true }
        );
        if (!user) return res.status(404).json({ success: false, message: 'User not found' });
        res.json({ success: true, user });
    } catch (error) {
        next(error);
    }
};

// @desc    Get all agents (for assignment dropdown)
// @route   GET /api/admin/agents
// @access  Private (agents, managers, admins)
const getAgents = async (req, res, next) => {
    try {
        const agents = await User.find({ role: { $in: ['agent', 'manager'] }, isActive: true })
            .select('name email avatar role department');
        res.json({ success: true, agents });
    } catch (error) {
        next(error);
    }
};

module.exports = { getDashboard, getUsers, updateUser, getAgents };
