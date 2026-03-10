const mongoose = require('mongoose');

const ticketSchema = new mongoose.Schema(
    {
        ticketId: {
            type: String,
            unique: true,
        },
        title: {
            type: String,
            required: [true, 'Title is required'],
            trim: true,
            maxlength: [200, 'Title cannot exceed 200 characters'],
        },
        description: {
            type: String,
            required: [true, 'Description is required'],
            trim: true,
        },
        category: {
            type: String,
            required: [true, 'Category is required'],
            enum: ['Technical Issue', 'Billing', 'Account', 'General Query', 'Other'],
        },
        subcategory: {
            type: String,
            default: '',
        },
        priority: {
            type: String,
            required: [true, 'Priority is required'],
            enum: ['Low', 'Medium', 'High', 'Critical'],
            default: 'Low',
        },
        status: {
            type: String,
            enum: ['Open', 'Assigned', 'In Progress', 'Pending', 'Resolved', 'Closed'],
            default: 'Open',
        },
        createdBy: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'User',
            required: true,
        },
        assignedTo: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'User',
            default: null,
        },
        attachments: [
            {
                filename: String,
                originalName: String,
                path: String,
                mimetype: String,
                size: Number,
                uploadedAt: { type: Date, default: Date.now },
            },
        ],
        resolutionNote: {
            type: String,
            default: '',
        },
        slaDeadline: {
            type: Date,
        },
        slaBreached: {
            type: Boolean,
            default: false,
        },
        firstResponseAt: {
            type: Date,
        },
        resolvedAt: {
            type: Date,
        },
        closedAt: {
            type: Date,
        },
        feedback: {
            rating: { type: Number, min: 1, max: 5 },
            comment: String,
            submittedAt: Date,
        },
        tags: [String],
    },
    {
        timestamps: true,
    }
);

// Auto-generate ticket ID before saving
ticketSchema.pre('save', async function () {
    if (!this.ticketId) {
        const count = await mongoose.model('Ticket').countDocuments();
        this.ticketId = `TKT-${String(count + 1).padStart(5, '0')}`;
    }

    // Set SLA deadline based on priority
    if (this.isNew) {
        const slaMap = {
            Critical: 15 * 60 * 1000,        // 15 minutes
            High: 60 * 60 * 1000,             // 1 hour
            Medium: 4 * 60 * 60 * 1000,       // 4 hours
            Low: 24 * 60 * 60 * 1000,         // 24 hours
        };
        this.slaDeadline = new Date(Date.now() + slaMap[this.priority]);
    }
});

module.exports = mongoose.model('Ticket', ticketSchema);
