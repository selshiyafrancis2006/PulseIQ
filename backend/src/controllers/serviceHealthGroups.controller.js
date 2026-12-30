const {
    validateGroupInput,
    getGroups,
    createGroup,
    updateGroup,
    deleteGroup
} = require('../services/serviceHealthGroups.service');

function validGroupId(value) {
    return /^\d+$/.test(value) &&
        Number.isSafeInteger(Number(value)) &&
        Number(value) > 0 && Number(value) <= 2147483647;
}

async function listGroups(req, res) {
    try {
        const groups = await getGroups(req.user.id, null, { withHistory: false });
        return res.json({ groups });
    } catch (error) {
        console.error('List Service Health groups failed:', error);
        return res.status(500).json({
            message: 'Failed to fetch service groups'
        });
    }
}

async function getGroup(req, res) {
    if (!validGroupId(req.params.groupId)) {
        return res.status(400).json({ message: 'Invalid group ID' });
    }

    try {
        const group = await getGroups(req.user.id, Number(req.params.groupId));

        if (!group) {
            return res.status(404).json({ message: 'Service group not found' });
        }

        return res.json(group);
    } catch (error) {
        console.error('Get Service Health group failed:', error);
        return res.status(500).json({
            message: 'Failed to fetch service group'
        });
    }
}

async function createGroupController(req, res) {
    const validationError = validateGroupInput(req.body);

    if (validationError) {
        return res.status(400).json({ message: validationError });
    }

    try {
        const group = await createGroup(req.user.id, req.body);
        return res.status(201).json(group);
    } catch (error) {
        console.error('Create Service Health group failed:', error);
        return res.status(error.status || 500).json({
            message: error.status ? error.message : 'Failed to create service group'
        });
    }
}

async function updateGroupController(req, res) {
    if (!validGroupId(req.params.groupId)) {
        return res.status(400).json({ message: 'Invalid group ID' });
    }

    const validationError = validateGroupInput(req.body, true);

    if (validationError) {
        return res.status(400).json({ message: validationError });
    }

    try {
        const group = await updateGroup(
            req.user.id,
            Number(req.params.groupId),
            req.body
        );

        if (!group) {
            return res.status(404).json({ message: 'Service group not found' });
        }

        return res.json(group);
    } catch (error) {
        console.error('Update Service Health group failed:', error);
        return res.status(error.status || 500).json({
            message: error.status ? error.message : 'Failed to update service group'
        });
    }
}

async function deleteGroupController(req, res) {
    if (!validGroupId(req.params.groupId)) {
        return res.status(400).json({ message: 'Invalid group ID' });
    }

    try {
        const deleted = await deleteGroup(
            req.user.id,
            Number(req.params.groupId)
        );

        if (!deleted) {
            return res.status(404).json({ message: 'Service group not found' });
        }

        return res.json({ message: 'Service group deleted' });
    } catch (error) {
        console.error('Delete Service Health group failed:', error);
        return res.status(500).json({
            message: 'Failed to delete service group'
        });
    }
}

module.exports = {
    listGroups,
    getGroup,
    createGroupController,
    updateGroupController,
    deleteGroupController
};
