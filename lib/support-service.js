/**
 * Support Ticket Service (Phase 3)
 * --------------------------------
 * Support tickets linked to customer accounts.
 * Customers can create tickets; admins/resellers can respond.
 */

class SupportService {
  constructor(pool) {
    this.pool = pool;
  }

  /**
   * Create a new support ticket.
   */
  async createTicket({ tenantId, customerId, resellerId, subject, description, priority = 'medium' }) {
    const result = await this.pool.query(`
      INSERT INTO support_tickets (tenant_id, customer_id, reseller_id, subject, description, priority)
      VALUES ($1, $2, $3, $4, $5, $6)
      RETURNING *
    `, [tenantId, customerId, resellerId, subject, description, priority]);

    const ticket = result.rows[0];

    // Add initial message from customer
    if (customerId) {
      await this.addMessage({
        ticketId: ticket.id,
        senderType: 'customer',
        senderId: customerId,
        senderName: 'Customer',
        message: description,
        isInternal: false
      });
    }

    return ticket;
  }

  /**
   * List tickets with optional filters.
   */
  async listTickets({ tenantId, status, customerId, resellerId, assignedTo, limit = 50, offset = 0 }) {
    let query = `
      SELECT st.*, c.username AS customer_name, a.username AS assigned_to_name
      FROM support_tickets st
      LEFT JOIN customers c ON st.customer_id = c.id
      LEFT JOIN admins a ON st.assigned_to = a.id
      WHERE st.tenant_id = $1
    `;
    const params = [tenantId];
    let idx = 2;

    if (status) { query += ` AND st.status = $${idx++}`; params.push(status); }
    if (customerId) { query += ` AND st.customer_id = $${idx++}`; params.push(customerId); }
    if (resellerId) { query += ` AND st.reseller_id = $${idx++}`; params.push(resellerId); }
    if (assignedTo) { query += ` AND st.assigned_to = $${idx++}`; params.push(assignedTo); }

    query += ` ORDER BY st.updated_at DESC LIMIT $${idx++} OFFSET $${idx++}`;
    params.push(limit, offset);

    const result = await this.pool.query(query, params);
    return result.rows;
  }

  /**
   * Get a ticket with its messages.
   */
  async getTicket(ticketId, tenantId) {
    const ticketResult = await this.pool.query(`
      SELECT st.*, c.username AS customer_name, a.username AS assigned_to_name
      FROM support_tickets st
      LEFT JOIN customers c ON st.customer_id = c.id
      LEFT JOIN admins a ON st.assigned_to = a.id
      WHERE st.id = $1 AND st.tenant_id = $2
    `, [ticketId, tenantId]);
    if (ticketResult.rows.length === 0) return null;

    const messagesResult = await this.pool.query(`
      SELECT * FROM ticket_messages
      WHERE ticket_id = $1
      ORDER BY created_at ASC
    `, [ticketId]);

    return {
      ...ticketResult.rows[0],
      messages: messagesResult.rows
    };
  }

  /**
   * Add a message to a ticket.
   */
  async addMessage({ ticketId, senderType, senderId, senderName, message, isInternal = false }) {
    const result = await this.pool.query(`
      INSERT INTO ticket_messages (ticket_id, sender_type, sender_id, sender_name, message, is_internal)
      VALUES ($1, $2, $3, $4, $5, $6)
      RETURNING *
    `, [ticketId, senderType, senderId, senderName, message, isInternal]);

    // Update ticket timestamp
    await this.pool.query(
      'UPDATE support_tickets SET updated_at = NOW() WHERE id = $1',
      [ticketId]
    );

    return result.rows[0];
  }

  /**
   * Update ticket status / assignment.
   */
  async updateTicket(ticketId, tenantId, { status, assignedTo, priority }) {
    const updates = [];
    const values = [];
    let idx = 1;

    if (status !== undefined) { updates.push(`status = $${idx++}`); values.push(status); if (status === 'resolved') updates.push(`resolved_at = NOW()`); }
    if (assignedTo !== undefined) { updates.push(`assigned_to = $${idx++}`); values.push(assignedTo); }
    if (priority !== undefined) { updates.push(`priority = $${idx++}`); values.push(priority); }

    if (updates.length === 0) return null;

    updates.push(`updated_at = NOW()`);
    values.push(ticketId, tenantId);

    const result = await this.pool.query(`
      UPDATE support_tickets SET ${updates.join(', ')} WHERE id = $${idx} AND tenant_id = $${idx + 1}
      RETURNING *
    `, values);

    return result.rows[0] || null;
  }

  /**
   * Get ticket statistics for dashboard.
   */
  async stats(tenantId) {
    const result = await this.pool.query(`
      SELECT status, priority, COUNT(*) AS count
      FROM support_tickets
      WHERE tenant_id = $1
      GROUP BY status, priority
      ORDER BY status, priority
    `, [tenantId]);
    return result.rows;
  }
}

module.exports = SupportService;
