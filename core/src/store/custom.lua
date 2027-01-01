-- Your own rewards. Dock5 writes this file once and never overwrites it.
--
-- Each function gets the buyer's server id and the amount, and must return true
-- when it worked. Anything else keeps the purchase waiting, and it is tried again.
-- The names appear on the Store page under "Custom". Restart the server after editing.

Custom = {}

-- Thank the buyer in chat.
function Custom.announce(source, amount)
    TriggerClientEvent('chat:addMessage', source, { args = { 'Store', 'Thank you for your support!' } })
    return true
end

-- A pistol on servers without an inventory resource. With ox_inventory, use an item reward.
function Custom.weapon_pistol(source, amount)
    GiveWeaponToPed(GetPlayerPed(source), GetHashKey('WEAPON_PISTOL'), 50 * amount, false, false)
    return true
end
