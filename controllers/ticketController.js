const Ticket = require('../models/Ticket');
const Comment = require('../models/Comment');
const User = require('../models/User');
const path = require('path');
const sendEmail = require('../utils/sendEmail');

// Helper: Auto-assign ticket (Round-Robin)
const autoAssignTicket = async (ticket) => {
    const agents = await User.find({ role: 'agent', isActive: true }).sort('lastLogin');
    if (agents.length > 0) {
        const nextAgent = agents[0]; // Simplistic round-robin: assign to agent who logged in longest ago
        ticket.assignedTo = nextAgent._id;
        ticket.status = 'Assigned';
        return nextAgent;
    }
    return null;
};

// @desc    Create ticket
// @route   POST /api/tickets
// @access  Private (customers, agents, admins)
const createTicket = async (req, res, next) => {
    try {
        const { title, description, category, subcategory, priority, tags } = req.body;

        const attachments = req.files
            ? req.files.map((f) => ({
                filename: f.filename,
                originalName: f.originalname,
                path: f.path,
                mimetype: f.mimetype,
                size: f.size,
            }))
            : [];

        const ticket = await Ticket.create({
            title,
            description,
            category,
            subcategory,
            priority,
            tags: tags ? JSON.parse(tags) : [],
            createdBy: req.user._id,
            attachments,
        });

        // Automatic assignment
        const assignedAgent = await autoAssignTicket(ticket);
        await ticket.save();

        await ticket.populate('createdBy', 'name email avatar role');
        if (assignedAgent) {
            await ticket.populate('assignedTo', 'name email avatar role');

            // Notify Agent
            try {
                await sendEmail({
                    email: assignedAgent.email,
                    subject: `New Ticket Assigned: ${ticket.ticketId}`,
                    message: `Ticket "${ticket.title}" has been automatically assigned to you.`,
                });
            } catch (err) { console.error('Email failed'); }
        }

        // Notify Requester
        try {
            await sendEmail({
                email: req.user.email,
                subject: `Ticket Created: ${ticket.ticketId}`,
                message: `Your ticket "${ticket.title}" has been created successfully.`,
            });
        } catch (err) { console.error('Email failed'); }

        res.status(201).json({ success: true, ticket });
    } catch (error) {
        next(error);
    }
};

// @desc    Get all tickets (with filters, pagination)
// @route   GET /api/tickets
// @access  Private
const getTickets = async (req, res, next) => {
    try {
        const { status, priority, category, search, page = 1, limit = 10, sort = '-createdAt' } = req.query;

        const query = {};

        // Customers see only their own tickets
        if (req.user.role === 'customer') {
            query.createdBy = req.user._id;
        }
        // Agents see assigned tickets + open ones
        if (req.user.role === 'agent') {
            query.$or = [{ assignedTo: req.user._id }, { status: 'Open' }];
        }

        if (status) query.status = status;
        if (priority) query.priority = priority;
        if (category) query.category = category;
        if (search) {
            query.$or = [
                { title: { $regex: search, $options: 'i' } },
                { ticketId: { $regex: search, $options: 'i' } },
                { description: { $regex: search, $options: 'i' } },
            ];
        }

        const total = await Ticket.countDocuments(query);
        const tickets = await Ticket.find(query)
            .populate('createdBy', 'name email avatar')
            .populate('assignedTo', 'name email avatar')
            .sort(sort)
            .skip((page - 1) * limit)
            .limit(parseInt(limit));

        res.json({
            success: true,
            tickets,
            pagination: {
                total,
                page: parseInt(page),
                pages: Math.ceil(total / limit),
                limit: parseInt(limit),
            },
        });
    } catch (error) {
        next(error);
    }
};

// @desc    Get single ticket
// @route   GET /api/tickets/:id
// @access  Private
const getTicket = async (req, res, next) => {
    try {
        const ticket = await Ticket.findById(req.params.id)
            .populate('createdBy', 'name email avatar role')
            .populate('assignedTo', 'name email avatar role');

        if (!ticket) {
            return res.status(404).json({ success: false, message: 'Ticket not found' });
        }

        // Customers can only view their own tickets
        if (req.user.role === 'customer' && ticket.createdBy._id.toString() !== req.user._id.toString()) {
            return res.status(403).json({ success: false, message: 'Not authorized' });
        }

        const comments = await Comment.find({ ticket: ticket._id })
            .populate('author', 'name email avatar role')
            .sort('createdAt');

        // Customers cannot see internal notes
        const filteredComments =
            req.user.role === 'customer' ? comments.filter((c) => !c.isInternal) : comments;

        res.json({ success: true, ticket, comments: filteredComments });
    } catch (error) {
        next(error);
    }
};

// @desc    Update ticket status
// @route   PUT /api/tickets/:id/status
// @access  Private (agents, managers, admins)
const updateTicketStatus = async (req, res, next) => {
    try {
        const { status, resolutionNote } = req.body;
        const ticket = await Ticket.findById(req.params.id);

        if (!ticket) {
            return res.status(404).json({ success: false, message: 'Ticket not found' });
        }

        ticket.status = status;

        if (status === 'In Progress' && !ticket.firstResponseAt) {
            ticket.firstResponseAt = new Date();
        }
        if (status === 'Resolved') {
            ticket.resolvedAt = new Date();
            if (resolutionNote) ticket.resolutionNote = resolutionNote;
        }
        if (status === 'Closed') {
            ticket.closedAt = new Date();
        }

        await ticket.save();
        await ticket.populate('createdBy assignedTo', 'name email avatar role');

        // Email Notification for Resolution or Closure
        if (status === 'Resolved' || status === 'Closed') {
            try {
                await sendEmail({
                    email: ticket.createdBy.email,
                    subject: `Ticket ${status}: ${ticket.ticketId}`,
                    message: `Your ticket "${ticket.title}" has been marked as ${status}.\n\nResolution Notes: ${resolutionNote || 'N/A'}`
                });
            } catch (err) { console.error('Email failed'); }
        }

        res.json({ success: true, ticket });
    } catch (error) {
        next(error);
    }
};

// @desc    Assign ticket to agent
// @route   PUT /api/tickets/:id/assign
// @access  Private (managers, admins)
const assignTicket = async (req, res, next) => {
    try {
        const { agentId } = req.body;

        const agent = await User.findById(agentId);
        if (!agent || !['agent', 'manager'].includes(agent.role)) {
            return res.status(400).json({ success: false, message: 'Invalid agent' });
        }

        const ticket = await Ticket.findByIdAndUpdate(
            req.params.id,
            { assignedTo: agentId, status: 'Assigned' },
            { new: true }
        )
            .populate('createdBy', 'name email avatar')
            .populate('assignedTo', 'name email avatar');

        if (!ticket) {
            return res.status(404).json({ success: false, message: 'Ticket not found' });
        }

        res.json({ success: true, ticket });
    } catch (error) {
        next(error);
    }
};

// @desc    Add comment to ticket
// @route   POST /api/tickets/:id/comments
// @access  Private
const addComment = async (req, res, next) => {
    try {
        const { message, isInternal } = req.body;
        const ticket = await Ticket.findById(req.params.id);

        if (!ticket) {
            return res.status(404).json({ success: false, message: 'Ticket not found' });
        }

        // Customers cannot add internal notes
        const internal = req.user.role === 'customer' ? false : isInternal === 'true' || isInternal === true;

        const attachments = req.files
            ? req.files.map((f) => ({
                filename: f.filename,
                originalName: f.originalname,
                path: f.path,
                mimetype: f.mimetype,
                size: f.size,
            }))
            : [];

        const comment = await Comment.create({
            ticket: ticket._id,
            author: req.user._id,
            message,
            isInternal: internal,
            attachments,
        });

        await comment.populate('author', 'name email avatar role');

        // Update ticket status if agent replies
        if (['agent', 'manager', 'admin'].includes(req.user.role) && ticket.status === 'Open') {
            ticket.status = 'In Progress';
            if (!ticket.firstResponseAt) ticket.firstResponseAt = new Date();
            await ticket.save();
        }

        // Email Notification for new comment
        try {
            await ticket.populate('createdBy assignedTo', 'email name');
            if (req.user.role === 'customer' && ticket.assignedTo) {
                // Notify Agent
                await sendEmail({
                    email: ticket.assignedTo.email,
                    subject: `New Comment on ${ticket.ticketId}`,
                    message: `Customer ${req.user.name} added a new comment to ticket "${ticket.title}".`
                });
            } else if (['agent', 'manager', 'admin'].includes(req.user.role) && !internal) {
                // Notify Customer
                await sendEmail({
                    email: ticket.createdBy.email,
                    subject: `New Reply on ${ticket.ticketId}`,
                    message: `Support Agent ${req.user.name} replied to your ticket "${ticket.title}".\n\nReply: ${message}`
                });
            }
        } catch (err) { console.error('Email failed'); }

        res.status(201).json({ success: true, comment });
    } catch (error) {
        next(error);
    }
};

// @desc    Submit feedback
// @route   POST /api/tickets/:id/feedback
// @access  Private (ticket owner only)
const submitFeedback = async (req, res, next) => {
    try {
        const { rating, comment } = req.body;
        const ticket = await Ticket.findById(req.params.id);

        if (!ticket) {
            return res.status(404).json({ success: false, message: 'Ticket not found' });
        }

        if (ticket.createdBy.toString() !== req.user._id.toString()) {
            return res.status(403).json({ success: false, message: 'Not authorized' });
        }

        if (!['Resolved', 'Closed'].includes(ticket.status)) {
            return res.status(400).json({ success: false, message: 'Can only rate resolved or closed tickets' });
        }

        ticket.feedback = { rating, comment, submittedAt: new Date() };
        ticket.status = 'Closed';
        ticket.closedAt = new Date();
        await ticket.save();

        res.json({ success: true, message: 'Feedback submitted', ticket });
    } catch (error) {
        next(error);
    }
};

// @desc    Delete ticket (admin only)
// @route   DELETE /api/tickets/:id
// @access  Private (admin)
const deleteTicket = async (req, res, next) => {
    try {
        const ticket = await Ticket.findByIdAndDelete(req.params.id);
        if (!ticket) {
            return res.status(404).json({ success: false, message: 'Ticket not found' });
        }
        await Comment.deleteMany({ ticket: req.params.id });
        res.json({ success: true, message: 'Ticket deleted' });
    } catch (error) {
        next(error);
    }
};

module.exports = {
    createTicket,
    getTickets,
    getTicket,
    updateTicketStatus,
    assignTicket,
    addComment,
    submitFeedback,
    deleteTicket,
};
